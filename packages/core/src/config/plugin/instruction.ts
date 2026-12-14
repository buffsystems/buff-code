export * as ConfigInstructionPlugin from "./instruction.js"

import { define } from "@opencode/plugin/effect/plugin"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { join } from "path"
import { Effect, Option, PubSub, Semaphore, Stream } from "effect"
import type { Entry } from "@opencode/schema/config"
import { Config } from "../../config.js"
import { sentLimits } from "../../buff/mobile/api-machine.js"
import { BuffShared } from "../../buff/shared.js"
import { InstructionApproval } from "../../instructions/approval.js"
import { InstructionExtras } from "../../instructions/extras.js"
import { InstructionFiles } from "../../instructions/files.js"
import { Reference } from "../../reference.js"
import { ConfigEntryObserver } from "./entry-observer.js"
import { ConfigInstructionSources } from "./instruction-sources.js"
import { Watcher } from "../../filesystem/watcher.js"
import { ConfigInstructionWatch } from "./instruction-watch.js"
import { InstructionDiscovery } from "../../instruction-discovery.js"
import { Location } from "../../location.js"

type Loaded =
  | {
      readonly type: "available"
      readonly files: InstructionDiscovery.File[]
      // Buff (#1137).
      readonly policy: InstructionDiscovery.Policy
      readonly warnings: InstructionFiles.Warning[]
    }
  | { readonly type: "unavailable" }

export const Plugin = define({
  id: "opencode.config.instruction",
  effect: Effect.fn(function* (ctx) {
    const discovery = yield* InstructionDiscovery.Service
    // Nothing this plugin watches or loads can contribute when both scopes
    // are disabled; skip the resolves, the watcher fiber, and the transform.
    if (!discovery.project && !discovery.global) return
    yield* Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const global = yield* Global.Service
      const location = yield* Location.Service
      const watcher = yield* Watcher.Service
      const changes = yield* PubSub.sliding<string>(1)
      const lock = Semaphore.makeUnsafe(1)
      const start = yield* fs.resolve(location.directory)
      const root = yield* fs.resolve(location.project.directory)
      const home = yield* fs.resolve(global.home)
      const project = discovery.project && FSUtil.contains(root, start)
      const stop = FSUtil.contains(home, start) ? home : root
      const globalFile = yield* fs.resolve(join(global.config, "AGENTS.md"))
      // Buff (#1137): the other client's own file of the user, read by the compatibility rule.
      const globalCompat = join(home, ".claude", "CLAUDE.md")
      // Buff (#1137): how files are read comes from the config; it is optional in bare compositions.
      const config = yield* Effect.serviceOption(Config.Service)
      const rescan: { run: Effect.Effect<void> } = { run: Effect.void }
      const entries: { entries: readonly Entry[] } = Option.isSome(config)
        ? yield* ConfigEntryObserver.observe(
            config.value,
            ctx.event,
            Effect.suspend(() => rescan.run),
          )
        : { entries: [] }
      const settings = (): InstructionFiles.Settings =>
        InstructionFiles.settings(
          entries.entries.map((entry) => (entry.type === "document" ? entry.info.instruction_files : undefined)),
          process.env[InstructionFiles.EXTRA_ENV],
          sentLimits(process.env),
          process.env[InstructionFiles.SOURCES_ENV],
        )
      const references = yield* Effect.serviceOption(Reference.Service)
      // Buff (#1137): the user's say on files a project imports from outside it — one per project.
      const decisions = yield* BuffShared.open<InstructionApproval.Decisions>({
        storage: ctx.storage,
        key: InstructionApproval.KEY,
        decode: InstructionApproval.decode,
        encode: (value) => ({ ...value }),
        changed: Effect.suspend(() => rescan.run),
      })
      const policyOf = (
        ours: boolean,
        rules: readonly InstructionExtras.Conditional[] = [],
        external: readonly string[] = [],
        brought: readonly InstructionExtras.Brought[] = [],
      ): InstructionDiscovery.Policy => ({
        settings: settings(),
        ours,
        within: [stop],
        project: root,
        home,
        rules,
        brought,
        imports: {
          state: InstructionApproval.state(decisions.get()[root], external),
          paths: external,
          decide: (decision) => decisions.set({ ...decisions.get(), [root]: decision }),
        },
      })
      const loaded: { current: Loaded } = {
        current: { type: "available", files: [], policy: policyOf(false), warnings: [] },
      }

      const publish = (update: Watcher.Update) => PubSub.publish(changes, update.path).pipe(Effect.asVoid)
      // The ancestor walk can reach the global file when the location sits
      // beneath the global config dir; global: false excludes it there too.
      // Buff (#1137): every name a directory may hold, in every directory from the working one up.
      const directories = project ? InstructionFiles.chain(start, stop) : []
      const candidates = [
        ...(discovery.global ? [globalFile, globalCompat] : []),
        ...InstructionFiles.startup({ global: [], directories })
          .map((item) => item.path)
          .filter((file) => discovery.global || file !== globalFile),
      ]
      for (const path of new Set(candidates)) {
        const updates = yield* watcher.subscribe({ path, type: "file" })
        yield* updates.pipe(Stream.runForEach(publish), Effect.forkScoped({ startImmediately: true }))
      }
      // Buff (#1137): rule directories — a rule may appear, change or go at any time.
      const ruleContext = {
        config: discovery.global ? global.config : undefined,
        home,
        project: project ? root : undefined,
      }
      for (const path of InstructionExtras.ruleDirectories(ruleContext))
        yield* ConfigInstructionWatch.directory(watcher, fs, path, publish)

      const sources = ConfigInstructionSources.make({
        fs,
        settings,
        global: discovery.global ? { file: globalFile, compat: globalCompat } : undefined,
        project: project ? { start, stop, directories } : undefined,
        globalFile,
        extra: Option.isSome(references) ? ConfigInstructionSources.extraDirectories(references.value) : undefined,
        rules: ruleContext,
        home,
        root,
        approved: () => decisions.get()[root] === "approved",
      })

      const refresh = Effect.fn("ConfigInstructionPlugin.refresh")(
        function* (file?: string) {
          const composed = yield* sources.load()
          loaded.current = composed
            ? {
                type: "available",
                files: composed.files,
                policy: policyOf(composed.ours, composed.conditional, composed.external, composed.brought),
                warnings: composed.warnings,
              }
            : { type: "unavailable" }
          if (!file) return
          yield* Effect.logDebug("instructions rescanned", {
            file,
            instructions:
              loaded.current.type === "available" ? loaded.current.files.map((item) => item.path) : "unavailable",
          })
        },
        (effect, ..._args: [file?: string]) => lock.withPermit(effect),
      )

      // Editor saves arrive as bursts of watcher events; settle before rescanning once. Subscribe
      // before debouncing so no update slips through while the debounce starts its pull.
      const updates = yield* PubSub.subscribe(changes)
      yield* Stream.fromSubscription(updates).pipe(
        Stream.debounce("100 millis"),
        Stream.runForEach((file) => refresh(file).pipe(Effect.andThen(discovery.reload()))),
        Effect.forkScoped({ startImmediately: true }),
      )
      rescan.run = refresh("config").pipe(Effect.andThen(discovery.reload()))
      yield* refresh()
      yield* discovery.transform((editor) => {
        if (loaded.current.type === "unavailable") {
          editor.unavailable()
          return
        }
        for (const file of loaded.current.files) editor.add(file)
        editor.policy(loaded.current.policy)
        for (const warning of loaded.current.warnings) editor.warn(warning)
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to activate instruction source", { cause }).pipe(
          Effect.andThen(discovery.transform((editor) => editor.unavailable())),
          Effect.asVoid,
        ),
      ),
    )
  }),
})

export * as SessionInstructions from "./instructions.js"

import { homedir } from "os"
import { dirname, relative } from "path"
import { Context, Effect, Layer, Option, Ref, Schema } from "effect"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Bus } from "../bus.js"
import { FSUtil } from "@opencode/util/fs-util"
import { InstructionDiscovery } from "../instruction-discovery.js"
import { InstructionFileText } from "../instructions/file-text.js"
import { InstructionExtras } from "../instructions/extras.js"
import { InstructionFiles } from "../instructions/files.js"
import { InstructionRules } from "../instructions/rules.js"
import { InstructionRead } from "../instructions/read.js"
import { Location } from "../location.js"
import { SessionEvent } from "./event.js"
import { MessageDecodeError } from "./error.js"
import { SessionMessage } from "./message.js"
import { SessionSchema } from "./schema.js"
import { SessionStore } from "./store.js"

const InjectedMetadata = Schema.Struct({
  instruction: Schema.Struct({ paths: Schema.Array(Schema.String) }),
})

export interface Interface {
  readonly load: (input: {
    readonly sessionID: SessionSchema.ID
    readonly paths: ReadonlyArray<string>
  }) => Effect.Effect<void, MessageDecodeError | FSUtil.Error>
  /**
   * Buff (#1137): the agent touched a file (read, wrote, edited it) — load the instruction files of
   * its directory and of the ones above it, below the Location root, that this chat has not seen.
   * `directory` — the path is a directory itself (a listing).
   */
  readonly near: (input: {
    readonly sessionID: SessionSchema.ID
    readonly path: string
    readonly directory?: boolean
  }) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionInstructions") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const fs = yield* FSUtil.Service
    const store = yield* SessionStore.Service
    const location = yield* Location.Service
    const discovery = yield* InstructionDiscovery.Service
    // Resolved once for the Location layer; the synthetic text and dedup ledger keep
    // absolute paths, but the human-facing description shows paths relative to the project
    // root so opening a subdirectory still describes paths from the project root.
    const root = yield* fs.resolve(location.project.directory)
    // Same-step parallel reads settle concurrently, so an in-memory claim guards each
    // Session/path pair while a load is in flight. The claim is released once the load
    // settles: the synthetic message metadata scanned below is the only lasting ledger,
    // so paths whose synthetics drop out of model-visible history (compaction, revert)
    // are re-discovered and re-injected instead of staying silently lost.
    const inFlight = yield* Ref.make<Map<SessionSchema.ID, Set<string>>>(new Map())

    const load = Effect.fn("SessionInstructions.load")(function* (input: Parameters<Interface["load"]>[0]) {
      const claimed = yield* Ref.modify(inFlight, (map) => {
        const existing = map.get(input.sessionID) ?? new Set<string>()
        const newlyClaimed = input.paths.filter((path) => !existing.has(path) && !discovery.excluded?.(path))
        if (newlyClaimed.length === 0) return [newlyClaimed, map]
        const next = new Map(map)
        next.set(input.sessionID, new Set([...existing, ...newlyClaimed]))
        return [newlyClaimed, next]
      })
      if (claimed.length === 0) return
      yield* Effect.gen(function* () {
        const alreadyInjected = yield* previouslyInjected(store, input.sessionID)
        const toInject = claimed.filter((path) => !alreadyInjected.has(path))
        if (toInject.length === 0) return
        // Buff (#1137): links, exclusions, the size limit and comments are handled by the one reader;
        // a file loaded on demand is cut at its limit with a note to read the rest.
        const policy = discovery.policy?.()
        const settings = policy?.settings ?? InstructionFiles.settings([])
        const files = yield* Effect.forEach(
          toInject,
          (path) =>
            Effect.promise(() =>
              InstructionRead.read(path, {
                within: policy?.within ?? [root],
                excluded: InstructionFiles.excluder(settings.exclude),
                maxFileBytes: settings.limits.maxFileBytes,
              }),
            ),
          { concurrency: "unbounded" },
        )
        // A rule arrives without its header; what a file imports arrives right after it.
        const rules = new Set(policy?.rules?.map((rule) => rule.path))
        const read = files.filter(InstructionRead.isRead).map((file) => ({
          ...file,
          content: rules.has(file.path) ? InstructionRules.parse(file.content).content : file.content,
          scope: "project" as const,
        }))
        const imported = yield* Effect.promise(() =>
          InstructionExtras.withImports(read, {
            settings,
            home: policy?.home ?? homedir(),
            project: policy?.project ?? root,
            approved: policy?.imports?.state === "approved",
          }),
        )
        // What the chat got at its start is not sent again as somebody's import.
        const listed = yield* discovery.list()
        const atStart = new Set(Array.isArray(listed) ? listed.map((file) => String(file.path)) : [])
        const readable = InstructionFiles.unique(imported.files)
          .filter((file) => !alreadyInjected.has(file.path) && !atStart.has(file.path))
          .map((file) => {
            const fitted = InstructionFiles.onDemand(file.path, file.content, settings.limits)
            return {
              path: file.path,
              content: fitted.cut
                ? InstructionFileText.cut(file.path, fitted.content, file.content.length)
                : file.content,
            }
          })
        if (readable.length === 0) return
        // Publish directly rather than through Session.synthetic: a Location-scoped layer
        // cannot depend on Session (it routes through LocationServiceMap, forming a type
        // cycle with this node). The durable publish commits the synthetic and its metadata
        // ledger atomically, so releasing the claim afterwards cannot readmit the paths.
        yield* bus.publish(SessionEvent.Synthetic, {
          sessionID: input.sessionID,
          text: InstructionFileText.files(readable),
          description: `Loaded ${readable.map((file) => describePath(root, file.path)).join(", ")}`,
          metadata: { instruction: { paths: readable.map((file) => file.path) } },
        })
      }).pipe(
        Effect.ensuring(
          Ref.update(inFlight, (map) => {
            const existing = map.get(input.sessionID)
            if (!existing) return map
            const remaining = new Set([...existing].filter((path) => !claimed.includes(path)))
            const next = new Map(map)
            if (remaining.size === 0) next.delete(input.sessionID)
            else next.set(input.sessionID, remaining)
            return next
          }),
        ),
      )
    })

    const near = Effect.fn("SessionInstructions.near")(
      function* (input: Parameters<Interface["near"]>[0]) {
        const resolved = yield* fs.resolve(input.path)
        const top = yield* fs.resolve(location.directory)
        if (!FSUtil.contains(top, resolved)) return
        // The Location root's own files are part of the chat's start; everything below it is on demand.
        const directories = InstructionFiles.chain(input.directory ? resolved : dirname(resolved), top).slice(1)
        const places = directories.flatMap(InstructionFiles.inDirectory)
        const exists = new Set(
          (yield* Effect.forEach(
            places,
            (item) => fs.existsSafe(item.path).pipe(Effect.map((found) => (found ? [item.path] : []))),
            { concurrency: "unbounded" },
          )).flat(),
        )
        const policy = discovery.policy?.()
        const compat = policy?.settings.compat ?? "fallback"
        // A file of ours found at the start keeps the other client's names unread below as well.
        const settings = policy?.settings ?? InstructionFiles.settings([])
        const selected = InstructionFiles.select(places, exists, compat)
          .filter((item) => !item.compat || compat === "both" || !policy?.ours)
          // A source that is switched off stays off below the top directory too.
          .filter((item) => InstructionFiles.allowed(settings, item.scope))
        // Rules whose `paths` name this file come with it.
        const rules = input.directory
          ? []
          : InstructionExtras.matching(
              policy?.rules ?? [],
              resolved,
              policy?.project ?? top,
              settings.limits,
            )
        const paths = [...selected.map((item) => item.path), ...rules]
        if (paths.length === 0) return
        yield* load({ sessionID: input.sessionID, paths })
      },
      Effect.catchCause(() => Effect.void),
    )

    return Service.of({ load, near })
  }),
)

function previouslyInjected(store: SessionStore.Interface, sessionID: SessionSchema.ID) {
  return Effect.gen(function* () {
    const history = yield* store.context(sessionID)
    return new Set(
      history
        .filter((message): message is SessionMessage.Synthetic => message.type === "synthetic")
        .flatMap(
          (message) =>
            Option.getOrUndefined(Schema.decodeUnknownOption(InjectedMetadata)(message.metadata))?.instruction.paths ??
            [],
        ),
    )
  })
}

// Paths are normally discovered under the project root, so the description shows them
// relative to it. A directly-loaded path outside the root falls back to its absolute form
// rather than emitting `../..` chains.
function describePath(root: string, path: string) {
  return FSUtil.contains(root, path) ? relative(root, path) : path
}

export const node = makeLocationNode({
  name: "session-instructions",
  layer,
  deps: [Bus.node, FSUtil.node, Location.node, SessionStore.node, InstructionDiscovery.node],
})

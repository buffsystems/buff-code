export * as InstructionDiscovery from "./instruction-discovery.js"

import { Context, Effect, Layer, Schema, Types } from "effect"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { createPatch } from "diff"
import { Bus } from "./bus.js"
import { Instructions } from "./instructions/index.js"
import type { InstructionApproval } from "./instructions/approval.js"
import type { InstructionExtras } from "./instructions/extras.js"
import { InstructionFiles } from "./instructions/files.js"
import { InstructionFileText } from "./instructions/file-text.js"
import { AbsolutePath } from "./schema.js"
import { State } from "./state.js"

export class File extends Schema.Class<File>("InstructionDiscovery.File")({
  path: AbsolutePath,
  content: Schema.String,
  // Buff (#1137): заметки памяти — данные, а не инструкции; модель читает их под своей подписью.
  kind: Schema.optionalKey(Schema.Literal("memory")),
  // Buff (#1137): чей файл инструкций — от этого подпись над ним в первом сообщении чата.
  scope: Schema.optionalKey(Schema.Literals(["global", "project", "local"])),
  // Buff (#1137): как файл попал в чат, если не сам по себе: его подключил другой файл (`from`) или он правило.
  origin: Schema.optionalKey(Schema.Literals(["import", "rule"])),
  from: Schema.optionalKey(Schema.String),
}) {}

const Files = Schema.Array(File)
const key = Instructions.Key.make("core/instructions")

export const Event = {
  Updated: Bus.ephemeral({ type: "instruction-discovery.updated", schema: {} }),
}

/** Buff (#1137): how instruction files are read here — shared with files loaded on demand. */
export interface Policy {
  readonly settings: InstructionFiles.Settings
  /** A file of ours was found for the project at the start: the other client's names stay unread. */
  readonly ours: boolean
  /** Directories a link may lead into. */
  readonly within: readonly string[]
  /** The user's home: `~/` in an import. */
  readonly home?: string
  /** The project root: rule patterns are relative to it. */
  readonly project?: string
  /** Every file brought in by an import or as a rule, loaded or waiting — for the list the user sees. */
  readonly brought?: readonly InstructionExtras.Brought[]
  /** Rules that wait for a matching file. */
  readonly rules?: readonly InstructionExtras.Conditional[]
  /** Files outside the project that its instruction files import, and the user's say on them. */
  readonly imports?: {
    readonly state: InstructionApproval.State
    readonly paths: readonly string[]
    readonly decide: (decision: InstructionApproval.Decision) => Effect.Effect<void>
  }
}

export type Data = {
  // Buff (#1137).
  policy?: Policy
  warnings: InstructionFiles.Warning[]
  files: Map<AbsolutePath, Types.DeepMutable<File>>
  available: boolean
  // Buff (#446): memory switched off in settings — applies to lazily loaded nested files too.
  excluded: (path: string) => boolean
  // Buff (#1137): what one chat does not get of the files loaded here (memory paused in that chat).
  hidden?: Hidden
}

/** For one chat: which of the loaded files it must not get. */
export type Hidden = (sessionID: string) => Effect.Effect<(file: File) => boolean>

export type Editor = {
  list: () => readonly Types.DeepMutable<File>[]
  // Map insertion order is render order: config adds global then nearest-to-farthest project files;
  // sibling contributors interleave by transform registration order.
  add: (file: File) => void
  update: (path: string, update: (file: Types.DeepMutable<File>) => void) => void
  remove: (path: string) => void
  unavailable: () => void
  exclude: (excluded: (path: string) => boolean) => void
  // Buff (#1137).
  policy: (policy: Policy) => void
  hide: (hidden: Hidden) => void
  warn: (warning: InstructionFiles.Warning) => void
}

export interface Interface extends State.Transformable<Editor> {
  // Discovery policy lives here because internal plugins have no per-composition options channel.
  // Move it into plugin config once plugins can consume their own options.
  readonly project: boolean
  readonly global: boolean
  readonly list: () => Effect.Effect<File[] | Instructions.Unavailable>
  readonly load: (sessionID?: string) => Effect.Effect<Instructions.List>
  // Buff (#446). Optional so test doubles of this service need not know about it.
  readonly excluded?: (path: string) => boolean
  // Buff (#1137). Optional for the same reason.
  readonly policy?: () => Policy | undefined
  readonly warnings?: () => readonly InstructionFiles.Warning[]
}

export const Options = Schema.Struct({
  project: Schema.optional(Schema.Boolean),
  global: Schema.optional(Schema.Boolean),
})
export type Options = typeof Options.Type

export class Service extends Context.Service<Service, Interface>()("@opencode/InstructionDiscovery") {}

export const layer = (options?: Options) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      const state = State.create<Data, Editor>({
        name: "instruction-discovery",
        initial: () => ({ files: new Map(), available: true, excluded: () => false, warnings: [] }),
        editor: (editor) => ({
          list: () => Array.from(editor.files.values()),
          add: (file) => editor.files.set(file.path, new File(file) as Types.DeepMutable<File>),
          update: (path, update) => {
            const current = editor.files.get(AbsolutePath.make(path))
            if (!current) return
            update(current)
            current.path = AbsolutePath.make(path)
          },
          remove: (path) => editor.files.delete(AbsolutePath.make(path)),
          unavailable: () => {
            editor.available = false
          },
          exclude: (excluded) => {
            editor.excluded = excluded
            for (const path of editor.files.keys()) if (excluded(path)) editor.files.delete(path)
          },
          policy: (policy) => {
            editor.policy = policy
          },
          hide: (hidden) => {
            editor.hidden = hidden
          },
          warn: (warning) => void editor.warnings.push(warning),
        }),
        notify: () => bus.publish(Event.Updated, {}).pipe(Effect.asVoid),
      })

      const source = (value: ReadonlyArray<File> | Instructions.Unavailable | Instructions.Removed) =>
        Instructions.make<ReadonlyArray<File>>({
          key,
          // Buff (#1137): the files' content opens the first user message; updates stay in history.
          placement: "opening",
          codec: Schema.toCodecJson(Files),
          read: Effect.succeed(value),
          render: {
            initial: render,
            changed: renderUpdate,
            removed: InstructionFileText.allRemoved,
          },
        })

      const list = Effect.fn("InstructionDiscovery.list")(function* () {
        const current = state.get()
        if (!current.available) return Instructions.unavailable
        return Array.from(current.files.values())
      })

      return Service.of({
        project: options?.project !== false,
        global: options?.global !== false,
        transform: state.transform,
        reload: state.reload,
        list,
        excluded: (path) => state.get().excluded(path),
        policy: () => state.get().policy,
        warnings: () => state.get().warnings,
        load: Effect.fn("InstructionDiscovery.load")(function* (sessionID?: string) {
          const all = yield* list()
          if (!Array.isArray(all)) return source(all)
          // Buff (#1137): a chat with memory paused gets the files without the memory among them.
          const hide = sessionID === undefined ? undefined : state.get().hidden
          const hidden = hide && sessionID !== undefined ? yield* hide(sessionID) : undefined
          const files = hidden ? all.filter((file) => !hidden(file)) : all
          return source(files.length === 0 ? Instructions.removed : files)
        }),
      })
    }),
  )

export function configured(options?: Options) {
  return makeLocationNode({
    service: Service,
    layer: layer(options),
    deps: [Bus.node],
  })
}

export const node = configured()

const render = InstructionFileText.opening

function renderUpdate(previous: ReadonlyArray<File>, current: ReadonlyArray<File>) {
  const changes = Instructions.diffByKey(
    previous,
    current,
    (file) => file.path,
    (before, after) => before.content !== after.content || before.kind !== after.kind || before.scope !== after.scope,
  )
  return [
    ...changes.removed.map(InstructionFileText.removed),
    ...changes.added.map(InstructionFileText.added),
    ...changes.changed.map(({ previous: before, current: after }) => {
      const patch = createPatch(after.path, before.content, after.content, "", "", { context: 3 })
      const diff = InstructionFileText.changedDiff(after, patch.slice(patch.indexOf("@@")).trimEnd())
      const replacement = InstructionFileText.changed(after)
      return diff.length < replacement.length ? diff : replacement
    }),
  ].join("\n\n")
}

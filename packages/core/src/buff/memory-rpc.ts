export * as BuffMemoryRpc from "./memory-rpc.js"

import { Duration, Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { BuffMemory } from "@opencode/schema/buff-memory"
import type { FSUtil } from "@opencode/util/fs-util"
import type { InstructionDiscovery } from "../instruction-discovery.js"
import { BuffConfigFiles } from "./config-files.js"
import type { BuffDisabled } from "./disabled.js"
import { BuffLocale } from "./locale.js"
import type { BuffMemoryFiles } from "./memory-files.js"
import { BuffMemoryLimits } from "./memory-limits.js"
import { BuffMemoryListing } from "./memory-listing.js"
import { BuffMemoryNotesRpc } from "./memory-notes.js"
import type { BuffMemoryPause } from "./memory-pause.js"
import { BuffMemoryStore } from "./memory-store.js"
import { BuffMemoryTool } from "./memory-tool.js"
import { BuffMemoryTools } from "./memory-tools.js"
import { BuffMemoryToolCall } from "./memory-tool-call.js"

/**
 * Память для клиентов (#446, #969, #1137): то, что окно, консоль, телефон и веб делают с памятью —
 * список файлов и их выключатели, чтение и запись, записи памяти, пауза в чате, решение о файлах
 * извне проекта. Сама память и её состояние — в memory.ts; здесь только ответы.
 */
const { refuse } = BuffConfigFiles
type Refusal = BuffConfigFiles.Refusal

export interface Deps {
  readonly fs: FSUtil.Interface
  readonly discovery: InstructionDiscovery.Interface
  readonly places: ReturnType<typeof BuffMemoryFiles.places>
  readonly dirs: BuffMemoryTool.Dirs
  readonly scopes: readonly BuffMemory.NoteScope[]
  readonly noteFiles: ReturnType<typeof BuffMemoryFiles.notes>
  readonly disabled: Effect.Success<ReturnType<typeof BuffDisabled.make>>
  /** Ключи в списке выключенного: вся память разом и память аккаунта в этом проекте. */
  readonly all: string
  readonly accountOff: string
  readonly reviewed: (file: string | undefined) => BuffMemoryLimits.Review
  readonly refreshNotes: Effect.Effect<void>
  /** Сказать открытым чатам и клиентам, что память изменилась. */
  readonly changed: Effect.Effect<void>
  /** Сколько ждать, пока изменённые файлы перечитают. */
  readonly settle: Duration.Input
  readonly pause: Effect.Success<ReturnType<typeof BuffMemoryPause.make>>
}

/** Что сказать человеку после `/pause-memory` (§5.1.1). */
const PAUSE_MESSAGE = {
  paused:
    "Memory paused for this chat — this conversation will not write or read new memories, and previously-loaded memory content should not be referenced.",
  resumed: "Memory resumed — memory content may be referenced and new memories can be saved.",
  inherited:
    "This chat cannot turn memory back on; resume it in the chat that started this one, or start a new chat.",
} as const
const pauseOutcome = (state: { paused: boolean; inherited?: boolean }) =>
  state.inherited ? "inherited" : state.paused ? "paused" : "resumed"

export const register = (ctx: Context, deps: Deps) => {
  const { fs, discovery, places, dirs, scopes, noteFiles, disabled, pause, reviewed } = deps
  const { refreshNotes, changed } = deps
  const [ALL, ACCOUNT_OFF] = [deps.all, deps.accountOff]
  const off = () => disabled.has(ALL)
  const place = (path: string) => places.find((item) => item.path === path)
  const brought = () => discovery.policy?.()?.brought ?? []

  const list = Effect.gen(function* () {
    const files = yield* BuffMemoryListing.files({
      fs,
      places,
      brought: brought(),
      enabled: (path) => !disabled.has(path),
      ...(discovery.policy?.()?.settings.compat ? { compat: discovery.policy()!.settings.compat } : {}),
    })
    const notesFile = (path: string) => ({ path, enabled: !disabled.has(path) })
    return {
      enabled: !off(),
      files,
      ...(discovery.warnings?.().length ? { warnings: [...(discovery.warnings?.() ?? [])] } : {}),
      notes: {
        account: notesFile(noteFiles.account),
        ...(noteFiles.project ? { project: notesFile(noteFiles.project) } : {}),
      },
    }
  })

  const known = (path: string) =>
    place(path) || brought().some((item) => item.path === path)
      ? Effect.void
      : refuse("invalid", BuffLocale.t("{file} is not a memory file of this directory.", { file: path }))

  const settled = Effect.sleep(deps.settle)
  const done = Effect.gen(function* () {
    yield* settled
    yield* refreshNotes
    yield* discovery.reload()
    yield* changed
    return undefined
  })
  // Перемена записи клиентом: открытые чаты и клиенты узнают о ней сразу, без ожидания.
  const noteChange = (run: () => Promise<BuffMemory.Note | undefined>) =>
    Effect.gen(function* () {
      const note = yield* Effect.promise(run)
      if (!note) return {}
      yield* refreshNotes
      yield* discovery.reload()
      yield* changed
      return { note }
    })
  const refused =
    <A>(call: { error: (kind: Refusal["kind"], message: string, data: {}) => unknown }) =>
    (effect: Effect.Effect<A, Refusal>) =>
      effect.pipe(Effect.mapError((refusal) => call.error(refusal.kind, refusal.message, {}) as never))

  return ctx.rpc.register(BuffMemory.Rpc, {
    list: () => list,
    read: (input, call) =>
      Effect.gen(function* () {
        yield* known(input.path)
        const text = yield* fs.readFileStringSafe(input.path).pipe(Effect.orElseSucceed(() => undefined))
        return { text: text ?? "" }
      }).pipe(refused(call)),
    write: (input, call) =>
      Effect.gen(function* () {
        yield* known(input.path)
        const unwritable = (cause: { message: string }): Refusal => ({
          kind: "unwritable",
          message: BuffLocale.t("Could not write {file}: {cause}", { file: input.path, cause: cause.message }),
        })
        // Оглавление памяти, поправленное человеком: убранная строка — убранная запись, пункт — новая.
        const scope = scopes.find(
          (item) => BuffMemoryStore.indexFile(BuffMemoryTool.placeOf(dirs, item).place.dir) === input.path,
        )
        if (scope)
          yield* Effect.tryPromise({
            try: () =>
              BuffMemoryStore.turn(BuffMemoryTool.placeOf(dirs, scope).place, (store) =>
                store.rewrite(input.text, () => BuffMemoryToolCall.made().id),
              ),
            catch: (cause) => unwritable(cause instanceof Error ? cause : new Error(String(cause))),
          })
        else
          yield* fs
            .writeWithDirs(input.path, input.text.endsWith("\n") || !input.text ? input.text : `${input.text}\n`)
            .pipe(Effect.mapError(unwritable))
        return yield* done
      }).pipe(refused(call)),
    enable: (input, call) =>
      Effect.gen(function* () {
        if (input.path !== undefined) yield* known(input.path)
        yield* disabled.set(input.path ?? ALL, input.enabled)
        return undefined
      }).pipe(refused(call)),
    useAccount: (input) =>
      Effect.gen(function* () {
        if (input.on !== undefined) yield* disabled.set(ACCOUNT_OFF, input.on)
        return { on: !disabled.has(ACCOUNT_OFF) }
      }),
    notes: () =>
      Effect.promise(async () => {
        const listed = await BuffMemoryNotesRpc.list(dirs)
        const shown = (scope: BuffMemory.NoteScope, notes: BuffMemory.Note[]) => ({
          notes,
          ...BuffMemoryLimits.over(reviewed(noteFiles[scope])),
        })
        return {
          account: shown("account", listed.account),
          ...(listed.project ? { project: shown("project", listed.project) } : {}),
        }
      }),
    imports: (input) =>
      Effect.gen(function* () {
        if (input.decision) yield* discovery.policy?.()?.imports?.decide(input.decision) ?? Effect.void
        const now = discovery.policy?.()?.imports
        return { state: now?.state ?? "none", paths: [...(now?.paths ?? [])] }
      }),
    pause: (input) =>
      input.paused === undefined
        ? pause.state(input.sessionID)
        : pause
            .set(input.sessionID, input.paused)
            .pipe(Effect.map((state) => ({ ...state, message: BuffLocale.t(PAUSE_MESSAGE[pauseOutcome(state)]) }))),
    noteAdd: (input) => noteChange(() => BuffMemoryNotesRpc.add(dirs, input)),
    noteEdit: (input) => noteChange(() => BuffMemoryNotesRpc.edit(dirs, input)),
    noteRemove: (input) => noteChange(() => BuffMemoryNotesRpc.remove(dirs, input)),
  })
}

export * as BuffMemoryTools from "./memory-tools.js"

import { Effect, Schema } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"
import { BuffMemoryText } from "./memory-text.js"
import { BuffMemoryTool } from "./memory-tool.js"
import { BuffMemoryToolCall } from "./memory-tool-call.js"

/**
 * Инструменты памяти, как их видит модель (#969, #1137): `memory_save`, `memory_update`,
 * `memory_forget`, `memory_read`. Описания и ответы — из шаблонов (`memory-text.ts`), работа с
 * каталогом памяти — в `memory-tool.ts`; здесь схемы ввода и регистрация.
 */

const Scope = Schema.Literals(["project", "account"])
const text = (name: string) => Schema.String.annotate({ description: BuffMemoryText.input(name) })

export const SaveInput = Schema.Struct({
  scope: Scope.annotate({ description: BuffMemoryText.input("save-scope") }),
  type: Schema.Literals(BuffMemoryEntry.TYPES).annotate({ description: BuffMemoryText.input("save-type") }),
  name: text("save-name"),
  description: text("save-description"),
  body: text("save-body"),
})
export const UpdateInput = Schema.Struct({
  id: text("id"),
  name: text("update-name"),
  description: text("update-description"),
  body: text("update-body"),
})
export const ForgetInput = Schema.Struct({ id: text("id") })
export const ReadInput = Schema.Struct({ note: text("read-note") })

const Changed = Schema.Struct({ id: Schema.String, scope: Scope, name: Schema.String })
const Read = Schema.Struct({ memories: Schema.Number })

export const register = (ctx: Context, options: BuffMemoryToolCall.Options) =>
  ctx.tool.transform((editor) => {
    // Одна запись — за вызов; новые чаты получают её строку в оглавлении с начала, идущие — обновлением.
    editor.add({
      name: BuffMemoryTool.TOOLS.save,
      options: { codemode: false },
      description: BuffMemoryText.description.save,
      input: SaveInput,
      output: Changed,
      execute: (input, context) =>
        BuffMemoryToolCall.unlessPaused(
          options,
          context.sessionID,
          Effect.gen(function* () {
            const at = yield* BuffMemoryToolCall.bound(options, context)
            const { record, similar } = yield* BuffMemoryToolCall.write(at, () =>
              BuffMemoryTool.save(at.dirs, input, BuffMemoryToolCall.made(String(context.sessionID))),
            )
            if (record.action === "known")
              return BuffMemoryToolCall.done(at, record, BuffMemoryText.known(BuffMemoryToolCall.named(at, record)))
            yield* at.changed
            return BuffMemoryToolCall.done(
              at,
              record,
              BuffMemoryText.saved(BuffMemoryToolCall.named(at, record), similar),
            )
          }),
        ),
    })
    editor.add({
      name: BuffMemoryTool.TOOLS.update,
      options: { codemode: false },
      description: BuffMemoryText.description.update,
      input: UpdateInput,
      output: Changed,
      execute: (input, context) =>
        BuffMemoryToolCall.unlessPaused(
          options,
          context.sessionID,
          Effect.gen(function* () {
            const at = yield* BuffMemoryToolCall.bound(options, context)
            const record = yield* BuffMemoryToolCall.write(at, () => BuffMemoryTool.update(at.dirs, input))
            yield* at.changed
            return BuffMemoryToolCall.done(at, record, BuffMemoryText.updated(BuffMemoryToolCall.named(at, record)))
          }),
        ),
    })
    editor.add({
      name: BuffMemoryTool.TOOLS.forget,
      options: { codemode: false },
      description: BuffMemoryText.description.forget,
      input: ForgetInput,
      output: Changed,
      execute: (input, context) =>
        BuffMemoryToolCall.unlessPaused(
          options,
          context.sessionID,
          Effect.gen(function* () {
            const at = yield* BuffMemoryToolCall.bound(options, context)
            const record = yield* BuffMemoryToolCall.write(at, () => BuffMemoryTool.forget(at.dirs, input))
            yield* at.changed
            return BuffMemoryToolCall.done(at, record, BuffMemoryText.removed(BuffMemoryToolCall.named(at, record)))
          }),
        ),
    })
    editor.add({
      name: BuffMemoryTool.TOOLS.read,
      options: { codemode: false },
      description: BuffMemoryText.description.read,
      input: ReadInput,
      output: Read,
      execute: (input, context) =>
        BuffMemoryToolCall.unlessPaused(
          options,
          context.sessionID,
          Effect.gen(function* () {
            const at = yield* BuffMemoryToolCall.bound(options, context)
            if (input.note.trim()) {
              const found = yield* BuffMemoryToolCall.attempt(() => BuffMemoryTool.one(at.dirs, input.note, at.shown))
              return {
                output: { memories: 1 },
                content: BuffMemoryText.read(BuffMemoryToolCall.named(at, found)),
                metadata: {
                  memory: {
                    action: "read",
                    notes: 1,
                    id: found.entry.id,
                    name: found.entry.name,
                    // Чья запись и о чём — строка шага называет её без чтения текста.
                    scope: found.scope,
                    description: found.entry.description,
                    ...(at.agent ? { agent: at.agent } : {}),
                  },
                },
              }
            }
            const places = yield* BuffMemoryToolCall.attempt(() => BuffMemoryTool.list(at.dirs, at.shown))
            const count = places.reduce((sum, place) => sum + place.entries.length, 0)
            return {
              output: { memories: count },
              content: BuffMemoryText.listed(places.map((place) => BuffMemoryToolCall.named(at, place))),
              metadata: { memory: { action: "read", notes: count } },
            }
          }),
        ),
    })
  })

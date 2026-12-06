export * as BuffLanguage from "./language.js"

import { Effect } from "effect"
import { SystemPart } from "@opencode/ai"
import { define } from "@opencode/plugin/effect/plugin"
import text from "./prompts/language.md" with { type: "text" }

/**
 * Язык человека (#1110): одно правило для любой модели и любого режима, субагентов тоже, — думать и
 * писать на языке последнего сообщения человека, если он не просил другой. Модели без такого правила
 * (кроме Kimi) думали и писали короткие строки между шагами по-английски.
 */

export function part(): string {
  return text.trim()
}

export const Plugin = define({
  id: "buff.language",
  effect: Effect.fn("BuffLanguage")(function* (ctx) {
    yield* ctx.session.hook("context", (event) =>
      Effect.sync(() => {
        event.system.push(SystemPart.make(part()))
      }),
    )
  }),
})

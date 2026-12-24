export * as BuffMemoryUnsaved from "./memory-unsaved.js"

import type { SessionMessage } from "../session/message.js"
import { BuffMemoryText } from "./memory-text.js"
import { BuffMemoryTool } from "./memory-tool.js"
import unsavedText from "./prompts/memory-unsaved.md" with { type: "text" }

/**
 * Buff (#1262): модель собралась записать просьбу в память — назвала инструмент в рассуждении, — а
 * ход закончила словами «запомнила» без вызова. Человек уверен, что просьба сохранена, а
 * следующие чаты о ней не знают. Такой ход продолжается один раз: модели сказано, что вызова не
 * было (`prompts/memory-unsaved.md`). Признак — имя инструмента, поэтому от языка не зависит.
 */
export const REMINDER = unsavedText.trim()

const WRITES: readonly string[] = [
  BuffMemoryTool.TOOLS.save,
  BuffMemoryTool.TOOLS.update,
  BuffMemoryTool.TOOLS.forget,
]

/** Память в этом чате включена: её правила ушли модели (на паузе и у прохода их нет). */
export const ruled = (system: readonly { readonly text: string }[]) =>
  system.some((part) => part.text.includes(BuffMemoryText.rules))

/** Пора ли напомнить: ход кончился ответом, запись в память задумана и не сделана, напоминания ещё не было. */
export function due(messages: readonly SessionMessage.Info[]): boolean {
  const turn = messages.slice(messages.findLastIndex((message) => message.type === "user") + 1)
  if (turn.some((message) => message.type === "synthetic" && message.text === REMINDER)) return false
  const parts = turn.flatMap((message) => (message.type === "assistant" ? message.content : []))
  if (parts.some((part) => part.type === "tool" && WRITES.includes(part.name))) return false
  return parts.some((part) => part.type === "reasoning" && WRITES.some((name) => part.text.includes(name)))
}

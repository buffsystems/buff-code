export * as BuffRepeatGuard from "./repeat-guard.js"

import type { SessionMessage } from "../session/message.js"

/**
 * Buff (#1184): модель может раз за разом вызывать один и тот же инструмент с теми же аргументами и
 * получать тот же ответ — ход идёт, пока человек не остановит (на стенде: 400 отправок одного
 * файла за 40 минут). После `limit` таких вызовов подряд модели говорят, что она повторяется; после
 * `2 × limit` ход заканчивается её текстом, без инструментов. Порог — `tool_repeat_limit` в
 * настройках (0 выключает); решение владельца: 5, сначала подсказать, потом остановить.
 */
export const DEFAULT_LIMIT = 5

export type Decision = "none" | "hint" | "stop"

/** Чем один вызов равен другому: инструмент, аргументы (порядок ключей не важен) и ответ. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`
  return JSON.stringify(value) ?? "null"
}

function signature(tool: SessionMessage.AssistantTool): string | undefined {
  const state = tool.state
  if (state.status === "completed") return stable([tool.name, state.input, state.content])
  if (state.status === "error") return stable([tool.name, state.input, state.error.message, state.content ?? null])
  return undefined
}

/** Сколько раз подряд, считая с конца хода, повторён один и тот же вызов с тем же ответом. */
export function run(messages: readonly SessionMessage.Info[]): number {
  const turn = messages.slice(messages.findLastIndex((message) => message.type === "user") + 1)
  const calls = turn.flatMap((message) =>
    message.type === "assistant"
      ? message.content.flatMap((part) => (part.type === "tool" ? [signature(part)] : []))
      : [],
  )
  const last = calls.at(-1)
  if (last === undefined) return 0
  const other = calls.findLastIndex((call) => call !== last)
  return calls.length - 1 - other
}

export function decide(messages: readonly SessionMessage.Info[], limit: number): Decision {
  if (limit <= 0) return "none"
  const repeated = run(messages)
  return repeated >= limit * 2 ? "stop" : repeated >= limit ? "hint" : "none"
}

/** Порог из настроек: последняя назвавшая его конфигурация главнее; не названо — свой. */
export function limit(config: readonly ({ readonly tool_repeat_limit?: number } | undefined)[]): number {
  return config.map((item) => item?.tool_repeat_limit).findLast((value) => value !== undefined) ?? DEFAULT_LIMIT
}

/** Подсказка модели: уходит в запрос, пока повторы продолжаются; в переписку не пишется. */
export const hint = (repeated: number) =>
  `<system-reminder>
You have now made the same tool call ${repeated} times in a row with the same arguments, and it returned the same result every time. The user has NOT sent a new message and has NOT asked again: nothing arrived after their one request above. The call already worked — repeating it changes nothing.

Do not call that tool with those arguments again. If the task is done, answer the user now in plain text. If it is not, take a different step.
</system-reminder>`

/** Последний запрос хода: инструменты отключены, модель отвечает текстом. */
export const STOP_PROMPT = `CRITICAL - THE SAME ACTION KEPT REPEATING

You repeated one tool call with the same arguments and the same result many times in a row. Tools are disabled until the next user input. Respond with text only.

STRICT REQUIREMENTS:
1. Do NOT make any tool calls
2. Answer in the language the user wrote in
3. Say plainly that the work was stopped because the same action kept repeating with the same result
4. Say briefly what has been done and what, if anything, is left

Respond with text ONLY.`

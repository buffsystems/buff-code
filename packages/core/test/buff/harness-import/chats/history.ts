// Продолжение перенесённого чата: история, которую движок соберёт для модели из сообщений чата.
import type { Message } from "@opencode/ai"
import { normalizeToolHistory } from "@opencode/ai/tool-history"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { toLLMMessages } from "@opencode/core/session/runner/to-llm-message"
import type { SessionTransfer } from "@opencode/schema/session-transfer"

/** Модель, которая продолжает чат, — не та, что вела его у источника. */
export const next = Model.Ref.make({ id: Model.ID.make("next-model"), providerID: Provider.ID.make("anthropic") })

/**
 * История для модели и её нарушения: каждый вызов инструмента сразу получает свой результат, нет
 * результата без вызова, первым говорит человек, и починке истории (`normalizeToolHistory`) нечего
 * исправлять.
 */
export function history(data: SessionTransfer.Data): { messages: readonly Message[]; problems: string[] } {
  const messages = toLLMMessages(data.messages, next)
  const problems: string[] = []
  let pending = new Set<string>()
  messages.forEach((m, index) => {
    if (m.role === "tool") {
      for (const part of m.content) {
        if (part.type !== "tool-result") continue
        if (!pending.delete(part.id)) problems.push(`#${index}: result ${part.id} without a call`)
      }
      return
    }
    if (pending.size) problems.push(`#${index}: calls ${[...pending].join(", ")} left without results`)
    pending = new Set(
      m.role === "assistant"
        ? m.content.flatMap((p) => (p.type === "tool-call" && p.providerExecuted !== true ? [p.id] : []))
        : [],
    )
  })
  if (pending.size) problems.push(`end: calls ${[...pending].join(", ")} left without results`)
  if (messages[0]?.role !== "user") problems.push(`first message is ${messages[0]?.role}`)
  if (normalizeToolHistory(messages) !== messages) problems.push("normalizeToolHistory changed the history")
  return { messages, problems }
}

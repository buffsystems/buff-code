// Buff (#1174): что из истории чата Buff Code нужно движку Claude Code на очередном шаге.
//
// Сам разговор помнит Claude Code; история Buff Code говорит только, где он остановился (якорь
// последнего записанного шага) и что человек написал с тех пор.
export * as ClaudeHistory from "./history.js"

import type { ContentPart } from "@opencode/ai"
import type { SessionMessage } from "@opencode/schema/session-message"
import { ClaudeEngine } from "./engine.js"
import type { ClaudeProtocol } from "./protocol.js"

/** Провайдер, под которым Claude Code стоит в каталоге моделей. */
export const PROVIDER = "claude-code"

/** Вложения сообщения такими, какими их получает любая модель: содержимым или текстом с путём к файлу. */
export type Attachments = (files: NonNullable<SessionMessage.User["files"]>) => ReadonlyArray<ContentPart>

/** Якорь последнего шага, который Claude Code закончил в этой истории. */
export function anchor(messages: ReadonlyArray<SessionMessage.Info>): ClaudeEngine.Anchor | undefined {
  for (const message of messages.toReversed()) {
    if (message.type !== "assistant") continue
    const found = ClaudeEngine.anchor(message.providerState)
    if (found) return found
  }
  return undefined
}

/**
 * Ходы после якоря, которые Claude Code не закончил (#1175): человек остановил ход или тот упал.
 * В чате они видны — запрос и написанная часть ответа, — а якоря у них нет: Claude Code,
 * запущенный заново от последнего законченного шага, их не знает. Они уходят ему одним блоком
 * перед новым сообщением — как прошлое разговора, не как новый запрос. Рассуждения и вызовы
 * инструментов не пересказываются; файл, сохранённый на диске, назван с путём (#1308). Пока процесс жив, блок не нужен: он помнит сам.
 */
export function missed(
  messages: ReadonlyArray<SessionMessage.Info>,
  attachments: Attachments,
): ClaudeProtocol.ContentBlock | undefined {
  const from = messages.findLastIndex(
    (message) => message.type === "assistant" && ClaudeEngine.anchor(message.providerState),
  )
  const to = messages.findLastIndex((message) => message.type === "assistant")
  if (to <= from) return undefined
  const lines = messages.slice(from + 1, to + 1).flatMap((message) => {
    if (message.type === "user") {
      const files = message.files?.length ? attachments(message.files) : []
      const said = [message.text, ...files.map((part) => (part.type === "text" ? part.text.trim() : ""))]
      const text = said.filter(Boolean).join("\n")
      return text ? [`User: ${text}`] : []
    }
    if (message.type !== "assistant") return []
    const said = message.content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n")
    return [said ? `You (unfinished): ${said}` : "You (unfinished): [nothing written yet]"]
  })
  return {
    type: "text",
    text: [MISSED_OPEN, ...lines, MISSED_CLOSE].join("\n"),
  }
}

const MISSED_OPEN =
  "<earlier-turns>\nThe turns below are an earlier part of this conversation. They were stopped or failed before you finished them, so they are missing from your memory. Treat them as history, not as a new request."
const MISSED_CLOSE = "</earlier-turns>"

/** Сообщения после последнего ответа модели: их Claude Code ещё не видел. */
export function unseen(messages: ReadonlyArray<SessionMessage.Info>) {
  const last = messages.findLastIndex((message) => message.type === "assistant")
  return messages.slice(last + 1).filter((message) => {
    // Отметку о своей фоновой задаче Claude Code знает сам: она — для ленты, а не для него.
    if (message.type === "synthetic") return message.metadata?.engine !== PROVIDER
    return message.type === "user" && Boolean(message.text || message.files?.length)
  }) as Array<SessionMessage.User | SessionMessage.Synthetic>
}

/** Они же — блоками протокола Claude Code. */
export function fresh(
  messages: ReadonlyArray<SessionMessage.Info>,
  attachments: Attachments,
): ClaudeProtocol.ContentBlock[][] {
  return unseen(messages).map((message) => [
    ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
    ...(message.type === "user" && message.files?.length ? attachments(message.files).flatMap(block) : []),
  ])
}

function block(part: ContentPart): ClaudeProtocol.ContentBlock[] {
  if (part.type === "text") return [{ type: "text", text: part.text }]
  if (part.type !== "media") return []
  const data = typeof part.data === "string" ? part.data : Buffer.from(part.data).toString("base64")
  const source = { type: "base64" as const, media_type: part.mediaType, data }
  if (part.mediaType.startsWith("image/")) return [{ type: "image", source }]
  return [{ type: "document", source, ...(part.filename ? { title: part.filename } : {}) }]
}

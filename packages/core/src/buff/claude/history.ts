// Buff (#1174): что из истории чата Buff Code нужно движку Claude Code на очередном шаге.
//
// Сам разговор помнит Claude Code; история Buff Code говорит только, где он остановился (якорь
// последнего записанного шага) и что человек написал с тех пор.
export * as ClaudeHistory from "./history.js"

import type { SessionMessage } from "@opencode/schema/session-message"
import { ClaudeEngine } from "./engine.js"
import type { ClaudeProtocol } from "./protocol.js"

/** Провайдер, под которым Claude Code стоит в каталоге моделей. */
export const PROVIDER = "claude-code"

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
 * инструментов не пересказываются. Пока процесс жив, блок не нужен: он помнит сам.
 */
export function missed(messages: ReadonlyArray<SessionMessage.Info>): ClaudeProtocol.ContentBlock | undefined {
  const from = messages.findLastIndex(
    (message) => message.type === "assistant" && ClaudeEngine.anchor(message.providerState),
  )
  const to = messages.findLastIndex((message) => message.type === "assistant")
  if (to <= from) return undefined
  const lines = messages.slice(from + 1, to + 1).flatMap((message) => {
    if (message.type === "user" && message.text) return [`User: ${message.text}`]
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
export function fresh(messages: ReadonlyArray<SessionMessage.Info>): ClaudeProtocol.ContentBlock[][] {
  const last = messages.findLastIndex((message) => message.type === "assistant")
  return messages.slice(last + 1).flatMap((message) => {
    // Отметку о своей фоновой задаче Claude Code знает сам: она — для ленты, а не для него.
    if (message.type === "synthetic" && message.metadata?.engine === PROVIDER) return []
    if (message.type === "synthetic") return [[{ type: "text" as const, text: message.text }]]
    if (message.type !== "user") return []
    const blocks = [
      ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
      ...(message.files ?? []).map(block),
    ]
    return blocks.length > 0 ? [blocks] : []
  })
}

type File = NonNullable<SessionMessage.User["files"]>[number]

function block(file: File): ClaudeProtocol.ContentBlock {
  const source = { type: "base64" as const, media_type: file.mime, data: file.data }
  if (file.mime.startsWith("image/")) return { type: "image", source }
  if (file.mime === "application/pdf") return { type: "document", source, ...(file.name ? { title: file.name } : {}) }
  // Текст — текстом, с именем файла; прочее модели не прочесть — называем, что приложено.
  if (file.mime.startsWith("text/") || file.mime === "application/json")
    return {
      type: "text",
      text: `<file name="${file.name ?? "attachment"}">\n${Buffer.from(file.data, "base64").toString("utf8")}\n</file>`,
    }
  return { type: "text", text: `[attached file: ${file.name ?? "attachment"} (${file.mime})]` }
}

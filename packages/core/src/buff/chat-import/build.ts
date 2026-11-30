// Buff (#973): чат источника — чатом движка. Сообщения человека и ответы модели с её
// рассуждением, исходные даты; id чата и сообщений — по времени источника, чтобы список и лента шли
// в его порядке. Модель источника названа у ответа (провайдер — сам источник); продолжает чат уже
// модель, выбранная человеком. Файлы — вложения сообщения человека: копия на диске и содержимое.
import { create } from "@opencode/schema/identifier"
import { SessionTransfer } from "@opencode/schema/session-transfer"
import { Schema } from "effect"
import type { ImportedChat, Source } from "./model.js"

/** Метка импорта в метаданных чата: откуда он и каким импортом пришёл. */
export const MARK = "buffImport"
export interface Mark {
  source: Source
  import: string
  key: string
}

/** Файл, уже лежащий на диске машины, — как его получает сообщение. */
export interface StoredFile {
  name: string
  mime: string
  /** Путь на диске. */
  path: string
  data: Uint8Array
}

export interface BuildInput {
  chat: ImportedChat
  source: Source
  importID: string
  /** Каталог чата на машине (проект или дом). */
  directory: string
  /** Файлы сообщения по номеру сообщения в `chat.messages`. */
  files?: ReadonlyMap<number, readonly StoredFile[]>
  /** Название, когда у источника его нет. */
  untitled: string
}

const decode = Schema.decodeUnknownSync(SessionTransfer.Data)

export function sessionOf(input: BuildInput): SessionTransfer.Data {
  const { chat } = input
  const times = chat.messages.map((m) => m.time).filter((t): t is number => t !== undefined)
  const created = chat.created ?? times[0] ?? Date.now()
  const updated = Math.max(chat.updated ?? created, ...times)
  // Сообщение без своего времени — сразу за предыдущим.
  let clock = created
  const messages = chat.messages.map((m, index) => {
    clock = Math.max(clock, m.time ?? clock)
    const at = clock
    clock += 1
    const id = "msg_" + create(false, at)
    if (m.role === "user") {
      const files = (input.files?.get(index) ?? []).map((f) => ({
        data: Buffer.from(f.data).toString("base64"),
        mime: f.mime,
        name: f.name,
        source: {
          type: "uri",
          uri: new URL(`file://${f.path.startsWith("/") ? "" : "/"}${f.path.replaceAll("\\", "/")}`).href,
        },
      }))
      return { id, type: "user", text: m.text, ...(files.length ? { files } : {}), time: { created: at } }
    }
    const content = [...(m.thinking ? [{ type: "reasoning", text: m.thinking }] : []), { type: "text", text: m.text }]
    return {
      id,
      type: "assistant",
      agent: "build",
      model: { providerID: input.source, id: m.model ?? input.source },
      content,
      finish: "stop",
      time: { created: at, completed: at },
    }
  })
  const mark: Mark = { source: input.source, import: input.importID, key: chat.key }
  return decode({
    info: {
      id: "ses_" + create(true, created),
      projectID: "global",
      title: chat.title?.trim() || input.untitled,
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created, updated, idle: updated, viewed: updated },
      outcome: "succeeded",
      location: { directory: input.directory },
      metadata: { [MARK]: mark },
    },
    messages,
  })
}

/** Метка импорта у чата, если он пришёл импортом. */
export function markOf(metadata: unknown): Mark | undefined {
  const mark = metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>)[MARK] : undefined
  if (!mark || typeof mark !== "object") return undefined
  const m = mark as Partial<Mark>
  return typeof m.import === "string" && typeof m.key === "string" && typeof m.source === "string"
    ? (m as Mark)
    : undefined
}

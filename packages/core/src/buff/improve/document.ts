// Buff (#1237): чат, как он уходит на сервер. Вся переписка — слова, размышления, инструменты,
// модель каждого ответа — и чаты помощников, которых он запускал; содержимое файлов вынесено рядом
// и названо своей SHA-256, поэтому одинаковое вложение едет один раз. Берётся только то, что было
// в чате в миг согласия. Pure.
import { createHash } from "node:crypto"
import { BuffSendFile } from "@opencode/schema/buff-send-file"

export const FORMAT = "buff-improve/v1"

export interface Transfer {
  readonly info: Readonly<Record<string, unknown>>
  readonly messages: readonly Readonly<Record<string, unknown>>[]
}

/** Файл, который агент отдал человеку: в чате лежит только путь к нему. */
export interface Handed {
  readonly file: string
  readonly name: string
  readonly mime: string
}

export interface Packed {
  readonly document: Record<string, unknown>
  readonly blobs: ReadonlyMap<string, Uint8Array>
  /** Отпечаток содержимого: тот же — чат с прошлой отправки не изменился. */
  readonly fingerprint: string
  /** Что внутри — для списка на сервере: сколько сообщений и какие модели отвечали. */
  readonly info: { messages: number; helpers: number; models: string[] }
}

export const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex")

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const timeOf = (message: Readonly<Record<string, unknown>>, key: "created" | "completed") => {
  const at = record(message.time) ? message.time[key] : undefined
  return typeof at === "number" ? at : undefined
}

/** Сообщение, которое в миг согласия уже было, и целиком: начатый ответ человек ещё не видел. */
const agreed = (consentAt: number) => (message: Readonly<Record<string, unknown>>) =>
  (timeOf(message, "completed") ?? timeOf(message, "created") ?? 0) <= consentAt

const DATA_URL = /^data:([^;,]*)(?:;[^,]*)?;base64,/

/** Заменить содержимое файлов именами: `data` вложения и `data:`-адреса в ответах инструментов. */
function lift(value: unknown, keep: (bytes: Uint8Array) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => lift(item, keep))
  if (typeof value === "string") {
    const url = DATA_URL.exec(value)
    return url ? `blob:${keep(Buffer.from(value.slice(url[0].length), "base64"))};${url[1]}` : value
  }
  if (!record(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) =>
      key === "data" && typeof item === "string" && item && typeof value.mime === "string"
        ? [key, `blob:${keep(Buffer.from(item, "base64"))}`]
        : [key, lift(item, keep)],
    ),
  )
}

/** Файлы, отданные агентом в этих сообщениях, — и у вложенных вызовов (#1128). */
export function handedIn(messages: readonly Readonly<Record<string, unknown>>[]): Handed[] {
  const found = new Map<string, Handed>()
  const look = (metadata: unknown) => {
    const sent = BuffSendFile.sentOf(metadata)
    if (sent) found.set(sent.file, { file: sent.file, name: sent.name, mime: sent.mime })
    const nested = record(metadata) ? metadata.toolCalls : undefined
    if (Array.isArray(nested)) nested.forEach(look)
  }
  for (const message of messages)
    for (const part of Array.isArray(message.content) ? message.content : [])
      if (record(part) && record(part.state)) look(part.state.metadata)
  return Array.from(found.values())
}

const modelsOf = (messages: readonly Readonly<Record<string, unknown>>[]) =>
  messages.flatMap((message) =>
    message.type === "assistant" && record(message.model)
      ? [`${String(message.model.providerID)}/${String(message.model.id)}`]
      : [],
  )

export async function pack(input: {
  readonly chat: Transfer
  readonly helpers: readonly Transfer[]
  readonly consentAt: number
  readonly version: string
  /** Байты отданного агентом файла; его уже нет или он изменился — undefined. */
  readonly read: (handed: Handed, chat: Transfer) => Promise<Uint8Array | undefined>
}): Promise<Packed> {
  const blobs = new Map<string, Uint8Array>()
  const keep = (bytes: Uint8Array) => {
    const sha = sha256(bytes)
    blobs.set(sha, bytes)
    return sha
  }
  const kept = agreed(input.consentAt)
  const taken = [input.chat, ...input.helpers]
    .map((chat) => ({ info: chat.info, messages: chat.messages.filter(kept) }))
    .filter((chat, index) => index === 0 || chat.messages.length > 0)
  const handed: Record<string, unknown>[] = []
  for (const chat of taken)
    for (const file of handedIn(chat.messages)) {
      const bytes = await input.read(file, chat)
      if (bytes) handed.push({ ...file, blob: `blob:${keep(bytes)}` })
    }
  const [chat, ...helpers] = taken.map((one) => ({
    info: one.info,
    messages: one.messages.map((message) => lift(message, keep)),
  }))
  const all = taken.flatMap((one) => one.messages)
  return {
    document: { format: FORMAT, version: input.version, consentAt: input.consentAt, chat, helpers, handed },
    blobs,
    // Переписка, а не всё подряд: имя чата, отметки и время просмотра содержимого не меняют.
    fingerprint: sha256(JSON.stringify([chat!.messages, helpers.map((helper) => helper.messages)])),
    info: { messages: all.length, helpers: helpers.length, models: Array.from(new Set(modelsOf(all))).toSorted() },
  }
}

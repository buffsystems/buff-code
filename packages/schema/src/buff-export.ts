export * as BuffExport from "./buff-export.js"

import { Schema } from "effect"
import type { BuffI18n } from "./buff-i18n.js"
import { BuffSendFile } from "./buff-send-file.js"
import { define } from "./rpc.js"

/**
 * Выгрузка чата файлом (#969, #1122): то, что человек читал в ленте, — его слова, ответы и файлы.
 * Markdown и PDF — для чтения, JSON — для программ. По умолчанию — только разговор; с `work` (#1122)
 * в выгрузку идёт и работа агента: размышления, вызовы инструментов, команды. Стоимость и модель
 * не идут никогда: человек знает модель по уровню, а не по имени. Pure.
 */

export const FORMATS = ["md", "json", "pdf"] as const
export type Format = (typeof FORMATS)[number]
export const MIME: Record<Format, string> = { md: "text/markdown", json: "application/json", pdf: "application/pdf" }

const portable = Schema.toStandardSchemaV1

/**
 * Выгрузка чата службой машины (#1122): вся переписка берётся на машине, файл собирается там же —
 * окну, консоли, телефону и вебу не нужно догружать длинный чат. `lang` — язык подписей в файле;
 * не назван — язык машины. Файл — байтами в base64.
 */
export const Rpc = define({
  id: "buff.export",
  methods: {
    file: {
      input: portable(
        Schema.Struct({
          session: Schema.String,
          format: Schema.Literals(FORMATS),
          work: Schema.optional(Schema.Boolean),
          lang: Schema.optional(Schema.Literals(["ru", "en"])),
        }),
      ),
      output: portable(Schema.Struct({ name: Schema.String, mime: Schema.String, data: Schema.String })),
      errors: { missing: portable(Schema.Struct({})) },
    },
  },
  events: {},
})

interface Part {
  readonly type?: unknown
  readonly text?: unknown
  readonly name?: unknown
  readonly state?: {
    readonly status?: unknown
    readonly input?: unknown
    readonly content?: readonly { readonly type?: unknown; readonly text?: unknown; readonly name?: unknown }[]
    readonly error?: { readonly message?: unknown }
    readonly metadata?: unknown
  }
}

interface File {
  readonly name?: unknown
  readonly mime?: unknown
  readonly data?: unknown
  readonly mention?: unknown
}

interface Message {
  readonly type?: unknown
  readonly text?: unknown
  readonly command?: unknown
  readonly output?: { readonly output?: unknown }
  readonly files?: readonly File[]
  readonly content?: readonly Part[]
  readonly time?: { readonly created?: unknown }
}

export interface Transfer {
  readonly info?: { readonly title?: unknown; readonly time?: { readonly created?: unknown } }
  readonly messages?: readonly Message[]
}

export interface Said {
  role: "user" | "assistant"
  time: number
  text: string
  files?: string[]
}

/** Картинка в чате: приложенная — байтами, отданная агентом — путём на машине. */
export type Picture = { mime: string; data: string } | { mime: string; path: string }

/** Кусок выгрузки — в порядке ленты; Markdown и PDF рисуют одни и те же куски. */
export type Piece =
  | { kind: "who"; role: "user" | "assistant" }
  | { kind: "text"; text: string }
  | { kind: "file"; name: string; picture?: Picture }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; name: string; input: string; output: string[]; error?: string }
  | { kind: "command"; command: string; output: string }

export interface Options {
  /** Работа агента: размышления, инструменты, команды (#1122). */
  readonly work?: boolean
}

/** Имя файла выгрузки: название чата без знаков, которых не терпит файловая система. */
export function fileName(title: string, format: Format): string {
  const safe = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  return `${safe || "chat"}.${format}`
}

const names = (list: readonly string[]) => (list.length ? { files: [...list] } : {})
const text = (value: unknown) => (typeof value === "string" ? value : "")
const isPicture = (mime: string) => mime.startsWith("image/")

/** Реплики чата по порядку: что сказано словами и какие файлы приложены или отданы. */
export function said(transfer: Transfer): Said[] {
  return (transfer.messages ?? []).flatMap((message): Said[] => {
    const time = typeof message.time?.created === "number" ? message.time.created : 0
    const shown = piecesOf(message, {})
    const words = shown.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []))
    const files = shown.flatMap((piece) => (piece.kind === "file" ? [piece.name] : []))
    const role = shown[0]?.kind === "who" ? shown[0].role : undefined
    return role ? [{ role, time, text: words.join("\n\n"), ...names(files) }] : []
  })
}

function userFile(file: File): Piece[] {
  if (file.mention || !text(file.name)) return []
  const mime = text(file.mime)
  const data = text(file.data)
  return [{ kind: "file", name: text(file.name), ...(isPicture(mime) && data ? { picture: { mime, data } } : {}) }]
}

function toolPiece(part: Part): Piece[] {
  const state = part.state
  if (!state || state.status === "streaming") return []
  const output = (state.content ?? []).flatMap((item) =>
    item.type === "text" && text(item.text)
      ? [text(item.text)]
      : item.type === "file" && text(item.name)
        ? [text(item.name)]
        : [],
  )
  const input = state.input && typeof state.input === "object" ? JSON.stringify(state.input, null, 2) : ""
  const error = state.status === "error" ? text(state.error?.message) : ""
  return [{ kind: "tool", name: text(part.name), input, output, ...(error ? { error } : {}) }]
}

function assistantPieces(parts: readonly Part[], options: Options): Piece[] {
  return parts.flatMap((part): Piece[] => {
    if (part.type === "text") return text(part.text) ? [{ kind: "text", text: text(part.text) }] : []
    if (part.type === "reasoning")
      return options.work && text(part.text).trim() ? [{ kind: "thinking", text: text(part.text) }] : []
    if (part.type !== "tool") return []
    const sent = BuffSendFile.sentOf(part.state?.metadata)
    if (sent) return [filePiece(sent)]
    // Инструмент, вызванный внутри другого вызова (#1128): отданный им файл записан у вложенного вызова.
    return [...(options.work ? toolPiece(part) : []), ...nestedSent(part.state?.metadata).map(filePiece)]
  })
}

function filePiece(sent: BuffSendFile.Sent): Piece {
  return {
    kind: "file",
    name: sent.name,
    ...(isPicture(sent.mime) ? { picture: { mime: sent.mime, path: sent.file } } : {}),
  }
}

function nestedSent(metadata: unknown): BuffSendFile.Sent[] {
  const calls = (metadata as { toolCalls?: unknown } | undefined)?.toolCalls
  return (Array.isArray(calls) ? calls : []).flatMap((call) => {
    const sent = BuffSendFile.sentOf(call)
    return sent ? [sent] : []
  })
}

/** Куски одного сообщения; пустое сообщение — без кусков, даже без «кто сказал». */
function piecesOf(message: Message, options: Options): Piece[] {
  const body = ((): Piece[] => {
    if (message.type === "user")
      return [
        ...(text(message.text) ? [{ kind: "text" as const, text: text(message.text) }] : []),
        ...(message.files ?? []).flatMap(userFile),
      ]
    if (message.type === "assistant") return assistantPieces(message.content ?? [], options)
    if (message.type === "shell" && options.work && text(message.command))
      return [{ kind: "command", command: text(message.command), output: text(message.output?.output) }]
    return []
  })()
  if (!body.length) return []
  return [{ kind: "who", role: message.type === "assistant" ? "assistant" : "user" }, ...body]
}

/** Весь чат кусками, в порядке ленты. */
export function pieces(transfer: Transfer, options: Options = {}): Piece[] {
  return (transfer.messages ?? []).flatMap((message) => piecesOf(message, options))
}

export const titleOf = (transfer: Transfer) => text(transfer.info?.title).trim()

/** Ограда кода, которую текст внутри не закроет раньше времени. */
export function fence(body: string, lang = ""): string {
  const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map((run) => run[0].length))
  const bar = "`".repeat(longest + 1)
  return `${bar}${lang}\n${body}\n${bar}`
}

const quote = (body: string) =>
  body
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n")

function pieceMarkdown(piece: Piece, t: BuffI18n.T): string[] {
  switch (piece.kind) {
    case "who":
      return [`## ${piece.role === "user" ? t("You") : "Buff Code"}`]
    case "text":
      return [piece.text]
    case "file":
      return [t("File: {name}", { name: piece.name })]
    case "thinking":
      return [quote(`**${t("Thinking")}**\n\n${piece.text.trim()}`)]
    case "tool":
      return [
        `**${t("Tool: {name}", { name: piece.name })}**`,
        ...(piece.input ? [fence(piece.input, "json")] : []),
        ...(piece.output.length ? [fence(piece.output.join("\n"))] : []),
        ...(piece.error ? [t("Error: {message}", { message: piece.error })] : []),
      ]
    case "command":
      return [
        `**${t("Command")}**`,
        fence(piece.output.trimEnd() ? `$ ${piece.command}\n${piece.output.trimEnd()}` : `$ ${piece.command}`, "sh"),
      ]
  }
}

/** Чат для чтения: заголовок, затем кто что сказал — в порядке ленты. */
export function markdown(transfer: Transfer, t: BuffI18n.T, options: Options = {}): string {
  const lines = [`# ${titleOf(transfer) || t("Chat")}`, ""]
  for (const piece of pieces(transfer, options)) lines.push(...pieceMarkdown(piece, t).flatMap((block) => [block, ""]))
  return lines.join("\n")
}

/** Чат данными: название, когда начат и реплики. */
export function json(transfer: Transfer): { title: string; created: number; messages: Said[] } {
  const created = transfer.info?.time?.created
  return { title: titleOf(transfer), created: typeof created === "number" ? created : 0, messages: said(transfer) }
}

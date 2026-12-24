// Buff (#1138): общая часть переноса чатов Claude Code и Codex — что получает движок (`Converted`,
// `Peek`), счёт разбора, ключ против дублей и мелкие помощники разборщиков. Сборка чата — `draft.ts`.
import type { Content } from "@opencode/schema/tool"
import type { SessionTransfer } from "@opencode/schema/session-transfer"
import type { Schema } from "effect"
/** Откуда чат. */
export type Source = "claude" | "codex"

/** Метка переноса в метаданных чата. */
export const MARK = "buffHarnessImport"
export interface Mark {
  source: Source
  /** Ключ чата: по нему повторный перенос не создаёт дубль. */
  key: string
  import?: string
}

/** Ключ чата у источника — один на сессию, сколько бы раз её ни переносили. */
export const dedupKey = (source: Source, sessionID: string): string => `${source}:${sessionID}`

/** Что встретилось при разборе: для отчёта и проверки. */
export interface Stats {
  /** Строк журнала. */
  records: number
  /** Сообщений чата движка. */
  messages: number
  /** Шагов инструментов. */
  tools: number
  /** Картинок и файлов, пришедших вложением. */
  images: number
  /** Пропущенные записи по виду. */
  skipped: Record<string, number>
  /** Строки, которые не разобрались (кроме оборванной последней). */
  errors: number
  /** Последняя строка оборвана на записи. */
  truncated: boolean
  /** Результаты инструментов без вызова — отброшены. */
  orphans: number
  /** Вызовы без результата — шаг с ошибкой «результата нет». */
  unanswered: number
  /** Версия программы, писавшей журнал. */
  version?: string
}

export const noStats = (): Stats => ({
  records: 0,
  messages: 0,
  tools: 0,
  images: 0,
  skipped: {},
  errors: 0,
  truncated: false,
  orphans: 0,
  unanswered: 0,
})

export const skip = (stats: Stats, kind: string) => {
  stats.skipped[kind] = (stats.skipped[kind] ?? 0) + 1
}

export interface Options {
  /** Каталог чата на машине; нет — рабочий каталог из журнала, нет и его — `home`. */
  directory?: string
  home: string
  /** Название, когда у чата его нет. */
  untitled: string
  /** Название извне (Codex: `session_index.jsonl`). */
  title?: string
  /** Id переноса — в метку чата. */
  importID?: string
  /**
   * Buff (#1198): источник ещё работает над диалогом. Последний ход не закрыт отметкой, а вызов
   * последнего ответа, у которого пока нет результата, — идущий, а не «результата нет».
   */
  live?: boolean
}

/** Чат, готовый к `SessionTransfer.import`. */
export interface Converted {
  source: Source
  key: string
  sessionID: string
  title?: string
  /** Рабочий каталог из журнала. */
  cwd?: string
  created: number
  updated: number
  data: SessionTransfer.Data
  stats: Stats
}

/** Быстрый взгляд на чат для списка предложения: начало и конец файла. */
export interface Peek {
  source: Source
  key: string
  sessionID: string
  title?: string
  /** Первые слова человека. */
  prompt?: string
  cwd?: string
  created?: number
  updated?: number
  /** Байт в файле. */
  size: number
  /** Чем начат диалог: `cli` — человеком в терминале, `sdk-…` — программой (#1254). */
  entrypoint?: string
  /**
   * Файл прочитан целиком, а сообщений в нём нет — только служебные строки (Claude Code заводит их,
   * открыв чат, где ничего не написали). Такой чат не предлагается: переносить нечего.
   */
  silent?: true
}

/** Вложение сообщения человека: байты в base64. */
export interface InlineFile {
  mime: string
  data: string
  name?: string
}

export interface ToolCall {
  id: string
  /** Имя инструмента в Buff Code (или исходное, если своего нет). */
  name: string
  input: Record<string, unknown>
  /** Исходное имя, если переименован. */
  original?: string
  /** Сведения для показа (`files` у `patch`). */
  metadata?: Record<string, Schema.Json>
  time: number
}

export interface ToolResult {
  content: Content[]
  error?: boolean
  time: number
}

/** Первая непустая строка, не длиннее 100 символов. */
export function firstLine(text: string | undefined): string | undefined {
  const line = text
    ?.split("\n")
    .map((l) => l.trim())
    .find(Boolean)
  if (!line) return undefined
  return line.length > 100 ? line.slice(0, 99) + "…" : line
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const str = (v: unknown): string => (typeof v === "string" ? v : "")

/** Время записи — ISO-строка или эпоха (с, мс) — в мс; не разобрать — undefined. */
export function epoch(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0)
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value)
  if (typeof value === "string" && value) {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? undefined : ms
  }
  return undefined
}

/** Картинка или документ из `data:`-ссылки. */
export function dataUrl(url: string): { mime: string; data: string } | undefined {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url)
  return match ? { mime: match[1]!, data: match[2]! } : undefined
}

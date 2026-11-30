// Buff (#973): переписка другого ИИ-сервиса, как её понял разбор архива, — до того как она стала
// чатами машины. У каждого источника свой разборщик (`chatgpt.ts`, `claude.ts`, …); дальше все
// одинаковы.

import type { BuffChatImport } from "@opencode/schema/buff-chat-import"

/** Откуда переписка. */
export type Source = BuffChatImport.Source

/** Файл при сообщении: байты — в архиве (`entry`), или только текст, который сервис из него извлёк. */
export interface ImportedFile {
  name: string
  mime?: string
  /** Имя файла в архиве. */
  entry?: string
  /** Текст файла, когда архив хранит его, а не сам файл. */
  text?: string
}

export interface ImportedMessage {
  role: "user" | "assistant"
  text: string
  /** Рассуждение модели перед ответом. */
  thinking?: string
  /** Эпоха, мс. */
  time?: number
  /** Модель источника, как он её назвал. */
  model?: string
  files?: ImportedFile[]
}

export interface ImportedChat {
  /** Id чата у источника: по нему повторная загрузка не создаёт дублей. */
  key: string
  title?: string
  created?: number
  updated?: number
  /** Ключ проекта источника. */
  project?: string
  messages: ImportedMessage[]
}

export interface ImportedProject {
  key: string
  /** Нет — источник не дал имени (ChatGPT): «ChatGPT — проект N». */
  name?: string
  instructions?: string
  docs: { name: string; text: string }[]
}

/** Чего в архиве нет, хотя в переписке оно было, — карточка итога говорит об этом. */
export interface Missing {
  pictures: number
  files: number
}

export interface Parsed {
  source: Source
  chats: ImportedChat[]
  projects: ImportedProject[]
  /** Что источник помнит о человеке и его личные инструкции — заметками памяти. */
  memory: string[]
  missing: Missing
}

/** Архив выгрузки: имена файлов и их содержимое. Одиночный JSON — архив из одного файла. */
export interface Archive {
  names(): readonly string[]
  text(name: string): Promise<string>
  bytes(name: string): Promise<Uint8Array>
}

export const noMissing = (): Missing => ({ pictures: 0, files: 0 })

/** Время источника — секунды, мс, ISO-строка или `{$date:{$numberLong}}` (Grok) — в мс эпохи. */
export function epoch(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0)
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value)
  if (typeof value === "string" && value.trim()) {
    if (/^\d+(\.\d+)?$/.test(value.trim())) return epoch(Number(value))
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? undefined : ms
  }
  if (value && typeof value === "object") {
    const date = (value as { $date?: unknown }).$date
    if (date !== undefined) {
      const long = date && typeof date === "object" ? (date as { $numberLong?: unknown }).$numberLong : date
      return epoch(typeof long === "string" ? Number(long) : long)
    }
  }
  return undefined
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const text = (v: unknown): string => (typeof v === "string" ? v : "")

/** Подряд идущие ответы модели — одно сообщение: так их показывает и сам источник. */
export function joinTurns(messages: ImportedMessage[]): ImportedMessage[] {
  const out: ImportedMessage[] = []
  for (const m of messages) {
    if (!m.text.trim() && !m.thinking?.trim() && !m.files?.length) continue
    const last = out.at(-1)
    if (last && last.role === "assistant" && m.role === "assistant") {
      out[out.length - 1] = {
        ...last,
        text: [last.text, m.text].filter((t) => t.trim()).join("\n\n"),
        thinking: [last.thinking, m.thinking].filter((t) => t?.trim()).join("\n\n") || undefined,
        files: [...(last.files ?? []), ...(m.files ?? [])],
        model: last.model ?? m.model,
      }
      continue
    }
    out.push(m)
  }
  return out.map((m) => (m.files?.length ? m : { ...m, files: undefined })).map(clean)
}

const clean = (m: ImportedMessage): ImportedMessage =>
  ({
    role: m.role,
    text: m.text,
    ...Object.fromEntries(
      Object.entries(m).filter(([k, v]) => k !== "role" && k !== "text" && v !== undefined && v !== ""),
    ),
  }) as ImportedMessage

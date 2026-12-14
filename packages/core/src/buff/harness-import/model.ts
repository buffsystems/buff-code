// Buff (#1138): что нашёл поиск и что с каждым найденным сделает перенос. Элемент предложения
// несёт своё действие — так перенос делает ровно то, что человек видел и отметил.
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import type { BuffI18n } from "@opencode/schema/buff-i18n"
import type { BuffMemoryStore } from "../memory-store.js"
import type { ChatRef } from "./chat-seam.js"
import type { Custom } from "./customs.js"
import type { Homes } from "./homes.js"
import type { Server } from "./mcp.js"
import type { Note } from "./memory.js"

export type Action =
  /** Сервер — в файл настроек Buff Code (`file`): пользователя, проекта или личный файл проекта. */
  | { do: "mcp"; file: string; name: string; config: Server }
  /** Команда или агент — файлом в каталог настроек `root`. */
  | { do: "custom"; root: string; custom: Custom }
  /**
   * Файл инструкций — туда, где его ещё нет. `imports` — строка `@путь` в конце: свой файл Buff Code
   * прячет ~/.claude/CLAUDE.md (compat=fallback), импорт оставляет его в силе.
   */
  | { do: "instructions"; from: string; to: string; imports?: string }
  /** Файл из .claude/ проекта — в .buffcode/ по тому же пути `rel`. */
  | { do: "file"; from: string; to: string; rel: string }
  /** Строку импорта `line` файла `target` — в конец своего файла инструкций `file` (создать, если нет). */
  | { do: "import"; file: string; target: string; line: string }
  /** Записи — в каталог памяти. */
  | { do: "memory"; place: BuffMemoryStore.Place; notes: Note[] }
  /** Папка — проектом Buff Code. */
  | { do: "project"; directory: string }
  /** Чат — чатом Buff Code в каталоге `directory`. */
  | { do: "chat"; ref: ChatRef; directory: string }

export interface Entry {
  key: string
  name: string
  source: BuffHarnessImport.Source
  detail?: string
  state?: "exists" | "unreadable" | "excluded"
  reason?: string
  notes?: string[]
  count?: number
  /** Откуда: файл или каталог источника. */
  origin?: string
  action?: Action
  children?: Entry[]
}

export interface Group {
  kind: BuffHarnessImport.GroupKind
  entries: Entry[]
}

export interface Scanned {
  scope: BuffHarnessImport.Scope
  project?: { id: string; name: string; directory: string }
  groups: Group[]
}

/** Проект Buff Code, как его знает движок. */
export interface KnownProject {
  id: string
  canonical: string
}

/** Всё, что поиску и переносу нужно от машины. */
export interface Env {
  homes: Homes
  /** Каталоги Buff Code: настройки пользователя и данные. */
  buff: { config: string; data: string }
  t: BuffI18n.T
  locale: BuffI18n.Locale
  now(): number
  /** Проекты Buff Code. */
  projects(): Promise<readonly KnownProject[]>
}

/** Элемент предложения для окна, консоли и телефона: без действий и путей. */
export function shown(entry: Entry): BuffHarnessImport.Item {
  return {
    key: entry.key,
    name: entry.name,
    source: entry.source,
    ...(entry.detail ? { detail: entry.detail } : {}),
    ...(entry.state ? { state: entry.state } : {}),
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(entry.notes?.length ? { notes: entry.notes } : {}),
    ...(entry.count !== undefined ? { count: entry.count } : {}),
    ...(entry.children ? { children: entry.children.map(({ children: _, ...leaf }) => shown(leaf)) } : {}),
  }
}

/** Можно отметить: не «уже есть», не «не прочитан», не «не переносится» и есть что делать. */
export const selectable = (entry: Entry): boolean => !entry.state && !!entry.action

/** Листья, которые можно отметить: элементы без частей и части элементов. */
export const leaves = (entries: readonly Entry[]): Entry[] =>
  entries.flatMap((entry) => (entry.children ? (entry.state ? [] : entry.children) : [entry]))

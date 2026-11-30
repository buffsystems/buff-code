// Buff (#973): ход импорта — архив разобран, дальше по чатам: проект источника → проект машины,
// файлы → на диск, чат → в движок; заметки памяти — одним разом в конце. Запись импорта
// сохраняется по ходу, так что окно и телефон видят, сколько пройдено, а прерванный импорт
// оставляет всё, что уже пришло. Повторная загрузка того же архива пропускает уже пришедшие чаты.
import { BuffChatImport } from "@opencode/schema/buff-chat-import"
import { sessionOf, type StoredFile } from "./build.js"
import { parseArchive, UnknownArchive } from "./detect.js"
import { ChatImportGrok } from "./grok.js"
import type { Archive, ImportedChat, ImportedProject, Parsed, Source } from "./model.js"

/** Что импорт оставил на машине — чтобы удалить его целиком. */
export interface Trail {
  sessions: { key: string; id: string }[]
  notes: string[]
}

export interface MadeProject {
  id: string
  name: string
  directory: string
  created: boolean
}

export interface Deps {
  open(path: string): Promise<Archive & { close(): Promise<void> }>
  /** Ключи чатов источника, уже пришедших прежними импортами. */
  known(source: Source): Promise<ReadonlySet<string>>
  /** Проект машины для проекта источника; undefined — проект не завести, чаты пойдут в личные. */
  project(input: {
    source: Source
    key: string
    name: string
    instructions?: string
    docs: ImportedProject["docs"]
  }): Promise<MadeProject | undefined>
  /** Каталог чатов вне проектов. */
  home: string
  saveFile(importID: string, chat: number, name: string, bytes: Uint8Array): Promise<string>
  importSession(data: ReturnType<typeof sessionOf>): Promise<string>
  addNotes(importID: string, notes: readonly string[]): Promise<string[]>
  save(record: BuffChatImport.Import, trail: Trail): Promise<void>
  t(text: string, params?: Record<string, string | number>): string
  now(): number
}

/** Больше — файл не переносится: столько не возьмёт и вложение чата. */
const FILE_MAX = 20 * 1024 * 1024

export function fresh(id: string, file: string, now: number): BuffChatImport.Import {
  return {
    id,
    source: null,
    file,
    state: "running",
    started: now,
    total: 0,
    passed: 0,
    imported: 0,
    skipped: 0,
    personal: 0,
    projects: [],
    memory: 0,
    missing: { pictures: 0, files: 0 },
  }
}

export async function run(deps: Deps, record: BuffChatImport.Import, path: string): Promise<BuffChatImport.Import> {
  const trail: Trail = { sessions: [], notes: [] }
  let current = record
  const save = async (next: Partial<BuffChatImport.Import>) => {
    current = { ...current, ...next }
    await deps.save(current, trail)
  }
  let archive: (Archive & { close(): Promise<void> }) | undefined
  try {
    archive = await deps.open(path)
    const parsed = await parseArchive(archive)
    await save({ source: parsed.source, total: parsed.chats.length, missing: { ...parsed.missing } })
    await pass(deps, archive, parsed, current, trail, save)
    const notes = parsed.memory.length ? await deps.addNotes(current.id, parsed.memory) : []
    trail.notes.push(...notes)
    await save({ memory: notes.length, state: "done", finished: deps.now() })
  } catch (err) {
    await save({ state: "failed", finished: deps.now(), error: explain(deps, err) })
  } finally {
    await archive?.close().catch(() => undefined)
  }
  return current
}

function explain(deps: Deps, err: unknown): string {
  if (err instanceof UnknownArchive)
    return deps.t("This file is not a chat export of ChatGPT, Claude, DeepSeek or Grok")
  if (err instanceof SyntaxError) return deps.t("The archive is damaged: a file inside it cannot be read")
  return err instanceof Error && err.message ? err.message : deps.t("The import failed")
}

async function pass(
  deps: Deps,
  archive: Archive,
  parsed: Parsed,
  record: BuffChatImport.Import,
  trail: Trail,
  save: (next: Partial<BuffChatImport.Import>) => Promise<void>,
) {
  const source = parsed.source
  const name = BuffChatImport.SOURCE_NAMES[source]
  const known = await deps.known(source)
  const missing = { ...parsed.missing }
  const projects = new Map<string, { -readonly [K in keyof BuffChatImport.Project]: BuffChatImport.Project[K] }>()
  // Проект без имени (ChatGPT) — «ChatGPT — проект N» по порядку.
  let unnamed = 0
  const projectFor = async (key: string | undefined) => {
    if (!key) return undefined
    const had = projects.get(key)
    if (had) return had
    const source_ = parsed.projects.find((p) => p.key === key) ?? { key, docs: [] }
    const title = source_.name?.trim() || deps.t("{source} — project {n}", { source: name, n: ++unnamed })
    const made = await deps.project({
      source,
      key,
      name: title,
      instructions: source_.instructions,
      docs: source_.docs,
    })
    if (!made) return undefined
    const shown = { ...made, unnamed: !source_.name?.trim(), chats: 0 }
    projects.set(key, shown)
    return shown
  }
  // Проекты с инструкциями или документами приходят, даже если чатов в них нет.
  for (const p of parsed.projects) if (p.instructions || p.docs.length) await projectFor(p.key)
  let { imported, skipped, personal } = record
  let passed = 0
  let lastSave = 0
  for (const [index, chat] of parsed.chats.entries()) {
    passed++
    if (known.has(chat.key)) skipped++
    else {
      const project = await projectFor(chat.project)
      const directory = project?.directory ?? deps.home
      const files = await filesOf(deps, archive, record.id, index, chat, missing)
      const id = await deps.importSession(
        sessionOf({
          chat,
          source,
          importID: record.id,
          directory,
          files,
          untitled: deps.t("Chat from {source}", { source: name }),
        }),
      )
      trail.sessions.push({ key: chat.key, id })
      imported++
      if (project) project.chats++
      else personal++
    }
    // Не на каждом чате: тысячи записей подряд — лишняя работа и лишние события.
    if (passed === parsed.chats.length || deps.now() - lastSave > 500) {
      lastSave = deps.now()
      await save({ passed, imported, skipped, personal, projects: shown(projects), missing: { ...missing } })
    }
  }
  await save({ passed, imported, skipped, personal, projects: shown(projects), missing: { ...missing } })
}

/** Проекты в записи: заведённые этим импортом и те прежние, куда он добавил чаты. */
const shown = (projects: Map<string, BuffChatImport.Project>) =>
  [...projects.values()].filter((p) => p.created || p.chats > 0)

async function filesOf(
  deps: Deps,
  archive: Archive,
  importID: string,
  index: number,
  chat: ImportedChat,
  missing: { pictures: number; files: number },
): Promise<Map<number, StoredFile[]>> {
  const out = new Map<number, StoredFile[]>()
  for (const [n, m] of chat.messages.entries()) {
    if (m.role !== "user" || !m.files?.length) continue
    const stored: StoredFile[] = []
    for (const f of m.files) {
      const bytes = f.entry
        ? await archive.bytes(f.entry).catch(() => undefined)
        : f.text !== undefined
          ? new TextEncoder().encode(f.text)
          : undefined
      if (!bytes || bytes.length > FILE_MAX) {
        missing[isPicture(f.name, f.mime) ? "pictures" : "files"]++
        continue
      }
      // У Grok у файла нет расширения: тип — по первым байтам.
      const sniffed = !f.mime && !/\.[a-z0-9]{2,5}$/i.test(f.name) ? ChatImportGrok.sniff(bytes) : undefined
      const name = sniffed ? `${f.name}.${sniffed.ext}` : f.name
      const mime = f.text !== undefined ? "text/plain" : (f.mime ?? sniffed?.mime ?? mimeOf(name))
      stored.push({ name, mime, path: await deps.saveFile(importID, index, name, bytes), data: bytes })
    }
    if (stored.length) out.set(n, stored)
  }
  return out
}

const isPicture = (name: string, mime?: string) =>
  mime?.startsWith("image/") || /\.(png|jpe?g|gif|webp|heic)$/i.test(name)

const MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
}

const mimeOf = (name: string) => MIMES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream"

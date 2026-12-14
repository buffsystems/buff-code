// Buff (#1138): память Claude Code и Codex — записями памяти Buff Code (#1137). Автопамять Claude
// Code и память его агентов уже устроены как у Buff Code: оглавление `MEMORY.md` и по файлу на
// запись с шапкой (имя, описание, тип) — запись переезжает 1:1. Номер записи — отпечаток файла
// источника: повтор ничего не дублирует, а запись, которую человек потом убрал (она в корзине),
// не возвращается. Запись с тем же именем, что уже есть, не перезаписывается.
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import type { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"
import { BuffMemoryStore } from "../memory-store.js"
import { frontmatter } from "./markdown.js"

export interface Note {
  id: string
  name: string
  description: string
  type?: BuffMemoryEntry.Type
  body: string
}
export interface Unreadable {
  name: string
  reason: string
}
export interface File {
  name: string
  content: string
}

const hash = (text: string) => {
  let value = 5381
  for (const sign of text) value = (Math.imul(value, 33) ^ sign.codePointAt(0)!) >>> 0
  return value.toString(36)
}
/** Номер записи по месту источника: тот же файл — тот же номер. */
export const noteID = (origin: string) => `i${hash(origin)}`

const text = (value: unknown) => (typeof value === "string" ? value.trim() : undefined)
const typeOf = (data: Record<string, unknown>) => {
  const nested =
    data.metadata && typeof data.metadata === "object" ? (data.metadata as Record<string, unknown>).type : undefined
  const type = text(data.type) ?? text(nested)
  return BuffMemoryEntry.isType(type) ? type : undefined
}
const firstLine = (body: string) =>
  body
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find(Boolean) ?? ""

/**
 * Каталог памяти Claude Code: файлы записей и оглавление. В оглавлении бывает и свой текст — не
 * указатели на файлы, а заметки, написанные прямо в нём (старый вид): он становится одной записью.
 */
export function claudeNotes(
  origin: string,
  files: readonly File[],
  t: BuffI18n.T,
): { notes: Note[]; unreadable: Unreadable[] } {
  const notes: Note[] = []
  const unreadable: Unreadable[] = []
  for (const file of files) {
    if (file.name === BuffMemoryEntry.INDEX) continue
    const parsed = frontmatter(file.content, t)
    if (!parsed.ok) {
      unreadable.push({ name: file.name, reason: parsed.reason })
      continue
    }
    const fileName = file.name.replace(/\.md$/i, "")
    const description = BuffMemoryEntry.oneLine(text(parsed.data.description) || firstLine(parsed.body) || fileName)
    notes.push({
      id: noteID(`${origin}/${file.name}`),
      name: text(parsed.data.name) || fileName,
      description,
      ...(typeOf(parsed.data) ? { type: typeOf(parsed.data) } : {}),
      body: parsed.body.trim(),
    })
  }
  const index = files.find((file) => file.name === BuffMemoryEntry.INDEX)?.content ?? ""
  const own = index
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() && !line.trim().startsWith("#") && !/^\s*[-*]\s*\[[^\]]*\]\([^)]*\.md\)/.test(line))
    .join("\n")
    .trim()
  if (own)
    notes.push({
      id: noteID(`${origin}/${BuffMemoryEntry.INDEX}`),
      name: "memory-index",
      description: BuffMemoryEntry.oneLine(firstLine(own)),
      body: own,
    })
  return { notes, unreadable }
}

/** Память Codex: файл — запись, первая строка — описание. Сырьё (`raw_memories`, сводки чатов) не берётся. */
export function codexNotes(origin: string, files: readonly File[]): Note[] {
  return files
    .filter((file) => file.content.trim())
    .map((file) => ({
      id: noteID(`${origin}/${file.name}`),
      name: `codex-${file.name.replace(/\.md$/i, "")}`,
      description: BuffMemoryEntry.oneLine(firstLine(file.content)),
      type: "user" as const,
      body: file.content.trim(),
    }))
}

/** Файлы `*.md` каталога, кроме скрытых; каталога нет — ничего. */
export async function markdownFiles(dir: string): Promise<File[]> {
  const names = await readdir(dir).catch(() => [] as string[])
  const files: File[] = []
  for (const name of names.filter((item) => item.endsWith(".md") && !item.startsWith(".")).sort()) {
    const content = await readFile(path.join(dir, name), "utf8").catch(() => undefined)
    if (content !== undefined) files.push({ name, content })
  }
  return files
}

/** Что каталог памяти Buff Code уже знает: номера и имена записей и номера убранных в корзину. */
export async function known(dir: string): Promise<{ ids: Set<string>; names: Set<string> }> {
  const files = await markdownFiles(dir)
  const entries = files
    .filter((file) => file.name !== BuffMemoryEntry.INDEX)
    .map((file) => BuffMemoryEntry.parse(file.name, file.content, "user"))
  const trash = await readdir(path.join(dir, ".trash")).catch(() => [] as string[])
  return {
    ids: new Set([...entries.map((entry) => entry.id), ...trash.map((name) => name.replace(/\.md$/, ""))]),
    names: new Set(entries.map((entry) => entry.name)),
  }
}

/** Запись уже есть (или убрана человеком): переносить нечего. */
export const present = (have: { ids: Set<string>; names: Set<string> }, note: Note) =>
  have.ids.has(note.id) || have.names.has(BuffMemoryEntry.slug(note.name))

/** Записи — в каталог памяти: новые добавляются, бывшие и тёзки пропускаются. */
export async function addNotes(
  place: BuffMemoryStore.Place,
  notes: readonly Note[],
): Promise<{ added: number; already: number }> {
  return BuffMemoryStore.turn(place, async (store) => {
    let added = 0
    let already = 0
    for (const note of notes) {
      const taken =
        store.find(note.id)?.id === note.id ||
        store.entries.some((entry) => entry.name === BuffMemoryEntry.slug(note.name))
      if (taken || (await store.removed(note.id))) {
        already++
        continue
      }
      await store.add({
        id: note.id,
        name: note.name,
        description: note.description || note.name,
        ...(note.body && note.body !== note.description ? { body: note.body } : {}),
        ...(note.type ? { type: note.type } : {}),
      })
      added++
    }
    return { added, already }
  })
}

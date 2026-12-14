export * as BuffMemoryNotesRpc from "./memory-notes.js"

import type { BuffMemory } from "@opencode/schema/buff-memory"
import type { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"
import { BuffMemoryStore } from "./memory-store.js"
import { BuffMemoryTool } from "./memory-tool.js"
import { BuffMemoryTools } from "./memory-tools.js"
import { BuffMemoryToolCall } from "./memory-tool-call.js"

/**
 * Записи памяти для клиентов (#969, #1137): список, добавить, поправить и убрать — то, что человек
 * делает с памятью на телефоне и в веб-клиенте, и отмена сохранённого из плашки. Клиент видит запись
 * как заметку: `text` — её описание в одну строку.
 */

type Note = BuffMemory.Note

export const note = (entry: BuffMemoryEntry.Entry): Note => ({
  id: entry.id,
  text: entry.description,
  ...(entry.saved ? { at: entry.saved } : {}),
  ...(entry.chat ? { chat: entry.chat } : {}),
  type: entry.type,
  name: entry.name,
  ...(entry.body ? { body: entry.body } : {}),
})

const at = (dirs: BuffMemoryTool.Dirs, scope: BuffMemory.NoteScope) => BuffMemoryTool.placeOf(dirs, scope).place

export async function list(dirs: BuffMemoryTool.Dirs): Promise<{ account: Note[]; project?: Note[] }> {
  return {
    account: (await BuffMemoryStore.entries(at(dirs, "account"))).map(note),
    ...(dirs.project ? { project: (await BuffMemoryStore.entries(at(dirs, "project"))).map(note) } : {}),
  }
}

export async function add(
  dirs: BuffMemoryTool.Dirs,
  input: { scope: BuffMemory.NoteScope; text: string },
): Promise<Note | undefined> {
  if (!input.text.trim()) return undefined
  const made = BuffMemoryToolCall.made()
  return BuffMemoryStore.turn(at(dirs, input.scope), async (store) =>
    note(await store.add({ id: made.id, saved: made.at, description: input.text })),
  )
}

export async function edit(
  dirs: BuffMemoryTool.Dirs,
  input: { scope: BuffMemory.NoteScope; id: string; text: string },
): Promise<Note | undefined> {
  if (!input.text.trim()) return undefined
  return BuffMemoryStore.turn(at(dirs, input.scope), async (store) => {
    const done = await store.edit(input.id, { description: input.text })
    return done && note(done.entry)
  })
}

export const remove = (dirs: BuffMemoryTool.Dirs, input: { scope: BuffMemory.NoteScope; id: string }) =>
  BuffMemoryStore.turn(at(dirs, input.scope), async (store) => {
    const gone = await store.remove(input.id)
    return gone && note(gone)
  })

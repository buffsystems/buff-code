export * as ChatImportNotes from "./notes.js"

import { BuffMemoryNotes } from "@opencode/schema/buff-memory-notes"
import { BuffMemoryStore } from "../memory-store.js"

/**
 * Заметки из переписок другого сервиса (#973) — память аккаунта: записи о человеке в его каталоге
 * памяти (#1137). Номер записи несёт номер импорта: по следу импорта его заметки убираются.
 */

/** Добавляет заметки импорта; уже сохранённое слово в слово не повторяется. Ответ — номера новых. */
export function add(place: BuffMemoryStore.Place, importID: string, texts: readonly string[]): Promise<string[]> {
  const at = new Date().toISOString()
  return BuffMemoryStore.turn(place, async (store) => {
    const ids: string[] = []
    for (const text of texts) {
      const clean = BuffMemoryNotes.clean(text)
      const have = store.entries.map((entry) => ({ id: entry.id, text: entry.description }))
      if (!clean || BuffMemoryNotes.same(have, clean)) continue
      const id = `imp-${importID}-${ids.length + 1}`
      await store.add({ id, description: clean, saved: at })
      ids.push(id)
    }
    return ids
  })
}

/** Убирает заметки импорта по его следу; остальные записи не трогает. */
export function undo(place: BuffMemoryStore.Place, ids: readonly string[]): Promise<void> {
  return BuffMemoryStore.turn(place, async (store) => {
    for (const id of ids) await store.remove(id)
  })
}

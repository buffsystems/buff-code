export * as BuffMemoryMigrate from "./memory-migrate.js"

import { readFile } from "node:fs/promises"
import path from "node:path"
import { BuffMemoryNotes } from "@opencode/schema/buff-memory-notes"
import { BuffMemoryStore } from "./memory-store.js"

/**
 * Переезд прежних заметок (#969) в каталог памяти (#1137). Прежний файл — список пунктов
 * `MEMORY.md` у пользователя или в корне проекта; каждый пункт становится записью с тем же
 * номером, датой и чатом. Прежний файл не меняется и не удаляется никогда: он может лежать в
 * чужом репозитории, и пока он цел, потерять нечего.
 *
 * Переезд идёт при каждой загрузке и повторно ничего не делает: что из какого файла уже взято,
 * записано в `.migrated.json` каталога — после того как новые записи прочитаны с диска обратно.
 * Поэтому запись, которую человек потом убрал, из прежнего файла не возвращается, а строка,
 * дописанная туда позже (старой версией, в другом рабочем дереве), приезжает.
 */

const LEDGER = ".migrated.json"
type Ledger = Record<string, string[]>

const ledgerFile = (dir: string) => path.join(dir, LEDGER)
async function ledgerOf(dir: string): Promise<Ledger> {
  try {
    const parsed: unknown = JSON.parse(await readFile(ledgerFile(dir), "utf8"))
    return parsed && typeof parsed === "object" ? (parsed as Ledger) : {}
  } catch {
    return {}
  }
}

const hash = (text: string) => {
  let value = 5381
  for (const sign of text) value = (Math.imul(value, 33) ^ sign.codePointAt(0)!) >>> 0
  return value.toString(36)
}

/**
 * Что в прежнем файле не было пунктом и не было заголовком — пояснение, написанное человеком.
 * Оно становится записью: первая строка — описание, весь текст — тело.
 */
function preamble(file: string): BuffMemoryNotes.Note[] {
  const lines = file
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !/^[-*]\s+\S/.test(line))
  return lines.length ? [{ id: `t${hash(lines.join("\n"))}`, text: lines.join("\n") }] : []
}

/**
 * Переносит прежний файл `source` в каталог `place`. Ответ — сколько записей добавлено. Копии
 * одной заметки из разных рабочих деревьев сливаются: по номеру и по тексту.
 */
export async function migrate(place: BuffMemoryStore.Place, source: string): Promise<number> {
  const file = await readFile(source, "utf8").catch(() => undefined)
  if (file === undefined) return 0
  const done = new Set((await ledgerOf(place.dir))[source] ?? [])
  const wanted = [...BuffMemoryNotes.parse(file), ...preamble(file)].filter((note) => !done.has(note.id))
  if (!wanted.length) return 0

  const added = await BuffMemoryStore.turn(place, async (store) => {
    const ids: string[] = []
    for (const note of wanted) {
      const [description, ...rest] = note.text.split("\n")
      const have = store.entries.map((entry) => ({ id: entry.id, text: entry.description }))
      if (store.find(note.id)?.id === note.id || (await store.removed(note.id))) continue
      if (BuffMemoryNotes.same(have, description!)) continue
      await store.add({
        id: note.id,
        description: description!,
        ...(rest.length ? { body: note.text } : {}),
        ...(note.at ? { saved: note.at } : {}),
        ...(note.chat ? { chat: note.chat } : {}),
      })
      ids.push(note.id)
    }
    return ids
  })

  // Отметка «взято» — только когда новые записи читаются с диска: иначе следующая загрузка повторит.
  const kept = new Set((await BuffMemoryStore.entries(place)).map((entry) => entry.id))
  if (!added.every((id) => kept.has(id))) return 0
  await BuffMemoryStore.turn(place, async () => {
    const ledger = await ledgerOf(place.dir)
    ledger[source] = [...new Set([...(ledger[source] ?? []), ...wanted.map((note) => note.id)])]
    await BuffMemoryStore.put(ledgerFile(place.dir), `${JSON.stringify(ledger, null, 2)}\n`)
  })
  return added.length
}

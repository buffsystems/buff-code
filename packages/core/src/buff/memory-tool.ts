export * as BuffMemoryTool from "./memory-tool.js"

import path from "node:path"
import { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"
import { BuffMemoryNotes } from "@opencode/schema/buff-memory-notes"
import { BuffMemoryStore } from "./memory-store.js"
import { BuffMemoryText } from "./memory-text.js"

/**
 * Инструменты памяти (#969, #1137): агент сохраняет запись — факт или предпочтение — в память
 * проекта или аккаунта, меняет её, убирает и читает: оглавление или одну запись целиком. Лента
 * показывает сделанное по записи вызова (`metadata.memory`), и человек может тут же отменить. Что и
 * когда делать, написано в шаблонах описаний (`prompts/memory-*.md`); хранит каталог памяти
 * (`memory-store.ts`); здесь — что с ним делает каждый инструмент.
 */

export const TOOLS = {
  save: "memory_save",
  update: "memory_update",
  forget: "memory_forget",
  read: "memory_read",
} as const

export type Scope = "project" | "account"
type Entry = BuffMemoryEntry.Entry
/** Каталоги памяти: аккаунта и — в проекте — проекта. */
export interface Dirs {
  readonly account: string
  readonly project?: string
}

/** Записи вызовов для ленты: что сделано с записью и чем это отменить. `text` — её описание. */
export interface Saved {
  action: "saved"
  scope: Scope
  id: string
  text: string
  type: BuffMemoryEntry.Type
  name: string
}
/** Такая запись уже есть: ничего не записано. */
export interface Known extends Omit<Saved, "action"> {
  action: "known"
}
export interface Updated extends Omit<Saved, "action"> {
  action: "updated"
  /** Прежние описание и текст — ими отменяется правка. */
  previous: string
  previousBody: string
  /** Прежнее имя — только когда правка его сменила: им отменяется переименование. */
  previousName?: string
  /** Новый текст записи: по нему клиент отличает «правка в силе» от «отменена», когда менялся только текст. */
  body: string
}
/** Убранная запись лежит в корзине каталога: возвращается по номеру. */
export interface Removed extends Omit<Saved, "action"> {
  action: "removed"
}
export type Change = Saved | Known | Updated | Removed

/** Память области: аккаунта — о человеке, проекта — о проекте. Вне проекта память проекта — аккаунт. */
export const placeOf = (dirs: Dirs, scope: Scope): { scope: Scope; place: BuffMemoryStore.Place } =>
  scope === "project" && dirs.project
    ? { scope, place: { dir: dirs.project, type: "project" } }
    : { scope: "account", place: { dir: dirs.account, type: "user" } }

// Памяти по порядку поиска записи: проект, затем аккаунт.
const placesOf = (dirs: Dirs) => [...(dirs.project ? [placeOf(dirs, "project")] : []), placeOf(dirs, "account")]

const record = (scope: Scope, entry: Entry) => ({
  scope,
  id: entry.id,
  text: entry.description,
  type: entry.type,
  name: entry.name,
})
// С чем сравнивают новую запись: описание — на повтор, описание с текстом — на ту же тему.
const described = (entry: Entry) => ({ id: entry.id, text: entry.description })
const whole = (entry: Entry) => ({ id: entry.id, text: `${entry.description} ${entry.body}` })

function checked(input: { description: string; body: string }) {
  const description = BuffMemoryEntry.oneLine(input.description)
  if (!description) throw new Error(BuffMemoryText.empty())
  // Текст, повторяющий описание слово в слово, ничего не добавляет: запись в одну строку.
  const body = input.body.trim()
  return { description, body: BuffMemoryEntry.oneLine(body) === description ? "" : body }
}

/**
 * Сохраняет запись в память её области. Уже сохранённое второй раз не пишется: ответом идёт прежняя
 * запись. `similar` — записи на ту же тему, которые уже были: модель решает, не заменяет ли новая
 * одну из них.
 */
export async function save(
  dirs: Dirs,
  input: { scope: Scope; type: BuffMemoryEntry.Type; name: string; description: string; body: string },
  made: { id: string; at: string; chat?: string },
): Promise<{ record: Saved | Known; similar: readonly Entry[] }> {
  const text = checked(input)
  const { scope, place } = placeOf(dirs, input.scope)
  return BuffMemoryStore.turn(place, async (store) => {
    const before = [...store.entries]
    const known = BuffMemoryNotes.same(before.map(described), text.description)
    if (known) return { record: { action: "known", ...record(scope, store.find(known.id)!) }, similar: [] }
    const entry = await store.add({
      ...text,
      type: input.type,
      name: input.name,
      id: made.id,
      saved: made.at,
      ...(made.chat ? { chat: made.chat } : {}),
    })
    const alike = new Set(
      BuffMemoryNotes.similar(before.map(whole), `${text.description} ${text.body}`).map((item) => item.id),
    )
    return {
      record: { action: "saved", ...record(scope, entry) },
      similar: before.filter((item) => alike.has(item.id)),
    }
  })
}

/**
 * Меняет имя, описание и текст записи — по номеру или имени, в той памяти, где она лежит. Номер,
 * день сохранения и чат остаются. То же имя — без переименования; занятое получает номер в конце.
 */
export async function update(
  dirs: Dirs,
  input: { id: string; name: string; description: string; body: string },
): Promise<Updated> {
  const text = checked(input)
  return change(dirs, input.id, async (store, entry, scope) => {
    const name = input.name.trim()
    const done = (await store.edit(entry.id, { ...text, ...(name && name !== entry.name ? { name } : {}) }))!
    return {
      action: "updated",
      ...record(scope, done.entry),
      previous: done.previous.description,
      previousBody: done.previous.body,
      ...(done.entry.name === done.previous.name ? {} : { previousName: done.previous.name }),
      body: done.entry.body,
    }
  })
}

/** Убирает запись — по номеру или имени. */
export async function forget(dirs: Dirs, input: { id: string }): Promise<Removed> {
  return change(dirs, input.id, async (store, entry, scope) => {
    await store.remove(entry.id)
    return { action: "removed", ...record(scope, entry) }
  })
}

async function change<R extends Change>(
  dirs: Dirs,
  key: string,
  apply: (store: BuffMemoryStore.Open, entry: Entry, scope: Scope) => Promise<R>,
): Promise<R> {
  // Номер ищется в обеих памятях раньше любого имени: одно имя может быть и в проекте, и в аккаунте.
  for (const by of ["id", "name"] as const) {
    for (const { scope, place } of placesOf(dirs)) {
      const done = await BuffMemoryStore.turn(place, async (store) => {
        const entry = store.entries.find((item) => item[by] === key.trim())
        return entry ? apply(store, entry, scope) : undefined
      })
      if (done) return done
    }
  }
  throw new Error(BuffMemoryText.missing(key))
}

export interface Listed {
  scope: Scope
  /** Оглавление этой памяти. */
  path: string
  entries: Entry[]
}

/** Записи каждой памяти. `shown` — какие оглавления модель получает (выключенные — нет). */
export async function list(dirs: Dirs, shown: (index: string) => boolean = () => true): Promise<Listed[]> {
  const places = placesOf(dirs).filter(({ place }) => shown(BuffMemoryStore.indexFile(place.dir)))
  return Promise.all(
    places.map(async ({ scope, place }) => ({
      scope,
      path: BuffMemoryStore.indexFile(place.dir),
      entries: await BuffMemoryStore.entries(place),
    })),
  )
}

/** Одна запись целиком — по номеру или имени — и её файл. */
export async function one(dirs: Dirs, key: string, shown: (index: string) => boolean = () => true) {
  const places = await list(dirs, shown)
  for (const by of ["id", "name"] as const) {
    for (const place of places) {
      const entry = place.entries.find((item) => item[by] === key.trim())
      if (entry) return { scope: place.scope, path: path.join(path.dirname(place.path), `${entry.name}.md`), entry }
    }
  }
  throw new Error(BuffMemoryText.missing(key))
}

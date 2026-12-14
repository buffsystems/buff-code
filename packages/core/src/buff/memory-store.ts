export * as BuffMemoryStore from "./memory-store.js"

import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"

/**
 * Каталог памяти на диске (#1137): оглавление `MEMORY.md` и по файлу на запись. Правда — файлы
 * записей; оглавление под них подгоняется при каждом чтении, так что сбой между записью файла и
 * оглавления чинится сам. Убранная запись уходит в `.trash` и возвращается оттуда с тем же номером
 * и датой. Перемены одного каталога идут по очереди.
 */

type Entry = BuffMemoryEntry.Entry
const TRASH = ".trash"

export interface Place {
  readonly dir: string
  /** Тип записи, где он не назван: память аккаунта — о человеке, проекта — о проекте. */
  readonly type: BuffMemoryEntry.Type
}

export interface Added {
  readonly description: string
  readonly body?: string
  readonly type?: BuffMemoryEntry.Type
  /** Имя; не задано или занято — из описания. */
  readonly name?: string
  readonly id: string
  readonly saved?: string
  readonly chat?: string
}

export interface Patch {
  readonly description?: string
  readonly body?: string
  readonly type?: BuffMemoryEntry.Type
  /** Новое имя записи (её файла). */
  readonly name?: string
}

/** Каталог, открытый на время одной перемены. */
export interface Open {
  /** Записи в порядке оглавления. */
  readonly entries: readonly Entry[]
  /** Запись по номеру или по имени. */
  find(key: string): Entry | undefined
  add(input: Added): Promise<Entry>
  edit(id: string, patch: Patch): Promise<{ entry: Entry; previous: Entry } | undefined>
  remove(id: string): Promise<Entry | undefined>
  restore(id: string): Promise<Entry | undefined>
  /** Запись с этим номером убрана и лежит в корзине. */
  removed(id: string): Promise<boolean>
  /** Оглавление, как его поправил человек: убранная строка — убранная запись, пункт — новая. */
  rewrite(index: string, made: () => string): Promise<void>
}

export const indexFile = (dir: string) => path.join(dir, BuffMemoryEntry.INDEX)
const entryFile = (dir: string, name: string) => path.join(dir, `${name}.md`)
const trashFile = (dir: string, id: string) => path.join(dir, TRASH, `${id.replace(/[^\w-]/g, "_")}.md`)
const text = (file: string) => readFile(file, "utf8").catch(() => undefined)

/** Запись целиком или никак: сначала рядом, потом переименованием. */
export async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const draft = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`)
  await writeFile(draft, content)
  await rename(draft, file)
}

async function load(place: Place): Promise<{ entries: Entry[]; index: string }> {
  const names = await readdir(place.dir).catch(() => [] as string[])
  const files = names.filter((name) => name.endsWith(".md") && !name.startsWith(".") && name !== BuffMemoryEntry.INDEX)
  const ids = new Set<string>()
  const entries: Entry[] = []
  for (const file of files.sort()) {
    const content = await text(path.join(place.dir, file))
    if (content === undefined) continue
    const entry = BuffMemoryEntry.parse(file, content, place.type)
    while (ids.has(entry.id)) entry.id = `${entry.id}x`
    ids.add(entry.id)
    entries.push(entry)
  }
  return { entries, index: (await text(indexFile(place.dir))) ?? "" }
}

const handID = (line: string, taken: ReadonlySet<string>) => {
  let hash = 5381
  for (const sign of line) hash = (Math.imul(hash, 33) ^ sign.codePointAt(0)!) >>> 0
  let id = `h${hash.toString(36)}`
  while (taken.has(id)) id = `${id}x`
  return id
}

async function open(place: Place, now: () => string) {
  const loaded = await load(place)
  let entries = loaded.entries
  let head: string[] = []
  const taken = () => new Set(entries.map((entry) => entry.name))
  const write = async (entry: Entry) => put(entryFile(place.dir, entry.name), BuffMemoryEntry.serialize(entry))

  const add = async (input: Added): Promise<Entry> => {
    const description = BuffMemoryEntry.oneLine(input.description)
    const entry: Entry = {
      id: input.id,
      // Имя, которого не дали, делается из описания — короткое; данное остаётся как дано.
      name: BuffMemoryEntry.freeName(input.name?.trim() || BuffMemoryEntry.brief(description), taken(), input.id),
      type: input.type ?? place.type,
      description,
      body: (input.body ?? "").trim(),
      saved: input.saved ?? now(),
      ...(input.chat ? { chat: input.chat } : {}),
      modified: now(),
    }
    await write(entry)
    entries = [...entries, entry]
    return entry
  }
  const edit = async (id: string, patch: Patch) => {
    const previous = entries.find((entry) => entry.id === id)
    if (!previous) return undefined
    // Новое имя — новый файл; номер прежний. Ссылки [[имя]] в других записях остаются как были.
    const others = new Set(entries.filter((item) => item !== previous).map((item) => item.name))
    const wanted = patch.name?.trim() ? BuffMemoryEntry.freeName(patch.name, others, id) : previous.name
    const entry: Entry = {
      ...previous,
      name: wanted,
      ...(patch.description === undefined ? {} : { description: BuffMemoryEntry.oneLine(patch.description) }),
      ...(patch.body === undefined ? {} : { body: patch.body.trim() }),
      ...(patch.type === undefined ? {} : { type: patch.type }),
      modified: now(),
    }
    await write(entry)
    if (entry.name !== previous.name) await unlink(entryFile(place.dir, previous.name)).catch(() => undefined)
    entries = entries.map((item) => (item === previous ? entry : item))
    return { entry, previous }
  }
  const remove = async (id: string) => {
    const entry = entries.find((item) => item.id === id)
    if (!entry) return undefined
    // Сначала копия в корзине, потом сам файл: сбой между ними оставляет запись на месте.
    await put(trashFile(place.dir, id), BuffMemoryEntry.serialize(entry))
    await unlink(entryFile(place.dir, entry.name))
    entries = entries.filter((item) => item !== entry)
    return entry
  }
  const restore = async (id: string) => {
    if (entries.some((entry) => entry.id === id)) return undefined
    const content = await text(trashFile(place.dir, id))
    if (content === undefined) return undefined
    const was = BuffMemoryEntry.parse(`${/^name:\s*(\S+)\s*$/m.exec(content)?.[1] ?? id}.md`, content, place.type)
    const entry: Entry = { ...was, id, name: BuffMemoryEntry.freeName(was.name, taken(), id) }
    await write(entry)
    await unlink(trashFile(place.dir, id))
    entries = [...entries, entry]
    return entry
  }
  // Сверка с оглавлением: порядок и шапка — из него, пункты, дописанные руками, становятся записями.
  const settle = async (index: string, mode: "repair" | "edit", made: (line: string) => string) => {
    const plan = BuffMemoryEntry.reconcile(entries, index, mode)
    for (const name of plan.remove) await remove(entries.find((entry) => entry.name === name)!.id)
    for (const change of plan.describe)
      await edit(entries.find((entry) => entry.name === change.name)!.id, { description: change.description })
    const adopted: string[] = []
    for (const line of plan.adopt) adopted.push((await add({ description: line, id: made(line) })).name)
    const order = [...plan.order, ...adopted]
    entries = [...entries].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
    head = plan.head
  }
  await settle(loaded.index, "repair", (line) => handID(line, new Set(entries.map((entry) => entry.id))))

  const store: Open = {
    get entries() {
      return entries
    },
    find: (key) => {
      const wanted = key.trim()
      return entries.find((entry) => entry.id === wanted) ?? entries.find((entry) => entry.name === wanted)
    },
    add,
    edit,
    remove,
    restore,
    removed: async (id) => (await text(trashFile(place.dir, id))) !== undefined,
    rewrite: (index, made) => settle(index, "edit", made),
  }
  const close = async () => {
    const index = BuffMemoryEntry.index(head, entries)
    if (index !== loaded.index && (index || loaded.index)) await put(indexFile(place.dir), index)
  }
  return { store, close }
}

/**
 * Одна перемена каталога: прочитать (и починить), сделать, записать оглавление. Перемены одного
 * каталога идут по очереди: вызовы одного шага модели приходят разом, и без очереди каждый читал
 * бы каталог до чужой записи.
 */
export function turn<T>(
  place: Place,
  run: (store: Open) => Promise<T>,
  now = () => new Date().toISOString(),
): Promise<T> {
  return inTurn(place.dir, async () => {
    const { store, close } = await open(place, now)
    try {
      return await run(store)
    } finally {
      // Починка при чтении не должна ронять чтение: каталог может быть только для чтения.
      await close().catch(() => undefined)
    }
  })
}

/** Записи каталога в порядке оглавления. */
export const entries = (place: Place) => turn(place, async (store) => [...store.entries])

const queues = new Map<string, Promise<unknown>>()
function inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
  const done = (queues.get(key) ?? Promise.resolve()).then(run, run)
  const settled = done.catch(() => undefined)
  queues.set(key, settled)
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return done
}

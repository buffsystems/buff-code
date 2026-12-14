// Каталог памяти (#1137): оглавление и по файлу на запись; правда — файлы, оглавление чинится
// при чтении; убранное возвращается из корзины с тем же номером и датой.
import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffMemoryStore } from "../../src/buff/memory-store"

const NOW = "2026-12-13T09:00:00.000Z"
const now = () => NOW
const place = async () => ({
  dir: path.join(await mkdtemp(path.join(os.tmpdir(), "memory-store-")), "memory"),
  type: "user" as const,
})
const index = (dir: string) => readFile(path.join(dir, "MEMORY.md"), "utf8")
const files = async (dir: string) => (await readdir(dir)).filter((name) => !name.startsWith(".")).sort()

test("a memory is a file of its own and one pointer line in the index — never its content", async () => {
  const at = await place()
  const saved = await BuffMemoryStore.turn(
    at,
    (store) =>
      store.add({
        id: "n1",
        name: "short-answers",
        type: "feedback",
        description: "Prefers short answers",
        body: "Answer briefly.\n**Why:** reads on the phone.",
        chat: "ses_1",
      }),
    now,
  )
  expect(saved).toEqual({
    id: "n1",
    name: "short-answers",
    type: "feedback",
    description: "Prefers short answers",
    body: "Answer briefly.\n**Why:** reads on the phone.",
    saved: NOW,
    chat: "ses_1",
    modified: NOW,
  })
  expect(await files(at.dir)).toEqual(["MEMORY.md", "short-answers.md"])
  expect(await index(at.dir)).toBe("- [short-answers](short-answers.md) — Prefers short answers\n")
  expect(await readFile(path.join(at.dir, "short-answers.md"), "utf8")).toContain("modified: 2026-12-13T09:00:00.000Z")
  expect(await BuffMemoryStore.entries(at)).toEqual([saved])
})

test("a name is made from the description when none is given, and a taken name gets a number", async () => {
  const at = await place()
  const names = await BuffMemoryStore.turn(at, async (store) => [
    (await store.add({ id: "a", description: "Цены в рублях" })).name,
    (await store.add({ id: "b", description: "Цены в рублях" })).name,
    (await store.add({ id: "c", name: "Цены в рублях", description: "Другое" })).name,
  ])
  expect(names).toEqual(["цены-в-рублях", "цены-в-рублях-2", "цены-в-рублях-3"])
})

test("a long text gets a short name; the whole text stays the description", async () => {
  const place = { dir: await mkdtemp(path.join(os.tmpdir(), "memory-store-")), type: "user" as const }
  const long =
    "Этот проект ведёт команда аналитики розничной сети, отчёты выходят по пятницам и согласуются с финансами"
  const entry = await BuffMemoryStore.turn(place, (store) => store.add({ id: "n1", description: long }))
  expect(entry.name).toBe("этот-проект-ведёт-команда-аналитики")
  expect(entry.description).toBe(long)
  // A name that was given is kept whole.
  const named = await BuffMemoryStore.turn(place, (store) =>
    store.add({ id: "n2", description: "x", name: "one two three four five six seven" }),
  )
  expect(named.name).toBe("one-two-three-four-five-six-seven")
})

test("an edit keeps id, name and the day it was saved, and stamps the change; found by id or by name", async () => {
  const at = await place()
  await BuffMemoryStore.turn(
    at,
    (store) => store.add({ id: "n1", name: "role", description: "Tester", saved: "2026-11-01T00:00:00.000Z" }),
    now,
  )
  const later = () => "2026-12-14T00:00:00.000Z"
  const changed = await BuffMemoryStore.turn(
    at,
    async (store) => store.edit(store.find("role")!.id, { description: "Senior tester", body: "Ten years." }),
    later,
  )
  expect(changed?.previous.description).toBe("Tester")
  expect(changed?.entry).toMatchObject({ id: "n1", name: "role", description: "Senior tester", body: "Ten years." })
  expect(changed?.entry.saved).toBe("2026-11-01T00:00:00.000Z")
  expect(changed?.entry.modified).toBe("2026-12-14T00:00:00.000Z")
  expect(await index(at.dir)).toBe("- [role](role.md) — Senior tester\n")
  expect(await BuffMemoryStore.turn(at, (store) => store.edit("zz", { description: "x" }))).toBeUndefined()
})

test("a removed memory leaves the index and its file, and comes back whole with the same id and dates", async () => {
  const at = await place()
  const saved = await BuffMemoryStore.turn(
    at,
    (store) => store.add({ id: "n1", name: "role", description: "Tester", body: "Body", chat: "c1" }),
    now,
  )
  await BuffMemoryStore.turn(at, (store) => store.add({ id: "n2", description: "Other" }), now)
  expect((await BuffMemoryStore.turn(at, (store) => store.remove("n1")))?.id).toBe("n1")
  expect(await files(at.dir)).toEqual(["MEMORY.md", "other.md"])
  expect(await index(at.dir)).toBe("- [other](other.md) — Other\n")
  expect(await BuffMemoryStore.turn(at, (store) => store.remove("n1"))).toBeUndefined()
  const back = await BuffMemoryStore.turn(
    at,
    (store) => store.restore("n1"),
    () => "2027-01-01T00:00:00.000Z",
  )
  expect(back).toEqual(saved)
  expect((await BuffMemoryStore.entries(at)).map((entry) => entry.id)).toEqual(["n2", "n1"])
  expect(await BuffMemoryStore.turn(at, (store) => store.restore("n1"))).toBeUndefined()
})

test("repair on load: a file the index does not list gets its line, a line without a file goes", async () => {
  const at = await place()
  await BuffMemoryStore.turn(at, (store) => store.add({ id: "n1", name: "kept", description: "Kept" }), now)
  // Сбой после записи файла и до записи оглавления; и сбой после удаления файла.
  await writeFile(path.join(at.dir, "orphan.md"), "---\nname: orphan\ndescription: Orphan\ntype: user\nid: n2\n---\n")
  await writeFile(path.join(at.dir, "MEMORY.md"), "# Память\n\n- [gone](gone.md) — Gone\n- [kept](kept.md) — Kept\n")
  await writeFile(path.join(at.dir, ".half.md.1.tmp"), "torn")
  expect((await BuffMemoryStore.entries(at)).map((entry) => entry.id)).toEqual(["n1", "n2"])
  expect(await index(at.dir)).toBe("# Память\n\n- [kept](kept.md) — Kept\n- [orphan](orphan.md) — Orphan\n")
})

test("with the index lost the memories are still there, and the index is written again", async () => {
  const at = await place()
  await BuffMemoryStore.turn(at, (store) => store.add({ id: "n1", name: "a", description: "First" }), now)
  await rm(path.join(at.dir, "MEMORY.md"))
  expect((await BuffMemoryStore.entries(at)).map((entry) => entry.description)).toEqual(["First"])
  expect(await index(at.dir)).toBe("- [a](a.md) — First\n")
})

test("written by hand: a bullet in the index and a plain file both become memories with stable ids", async () => {
  const at = await place()
  await mkdir(at.dir, { recursive: true })
  await writeFile(path.join(at.dir, "MEMORY.md"), "- Отчёты в рублях\n")
  await writeFile(path.join(at.dir, "deploy-days.md"), "Deploys go out on Tuesdays\n")
  const first = await BuffMemoryStore.entries(at)
  expect(first.map((entry) => [entry.name, entry.description, entry.type])).toEqual([
    ["deploy-days", "Deploys go out on Tuesdays", "user"],
    ["отчёты-в-рублях", "Отчёты в рублях", "user"],
  ])
  expect((await BuffMemoryStore.entries(at)).map((entry) => entry.id)).toEqual(first.map((entry) => entry.id))
  expect(await index(at.dir)).toBe(
    "- [deploy-days](deploy-days.md) — Deploys go out on Tuesdays\n- [отчёты-в-рублях](отчёты-в-рублях.md) — Отчёты в рублях\n",
  )
})

test("the person rewrites the index: a removed line removes, a changed hook renames, a bullet adds", async () => {
  const at = await place()
  await BuffMemoryStore.turn(at, async (store) => {
    await store.add({ id: "n1", name: "a", description: "First" })
    await store.add({ id: "n2", name: "b", description: "Second" })
  })
  await BuffMemoryStore.turn(at, (store) =>
    store.rewrite("# Мои заметки\n\n- [b](b.md) — Second, corrected\n- Третья\n", () => "n3"),
  )
  expect((await BuffMemoryStore.entries(at)).map((entry) => [entry.id, entry.description])).toEqual([
    ["n2", "Second, corrected"],
    ["n3", "Третья"],
  ])
  expect(await index(at.dir)).toBe("# Мои заметки\n\n- [b](b.md) — Second, corrected\n- [третья](третья.md) — Третья\n")
  expect((await BuffMemoryStore.turn(at, (store) => store.restore("n1")))?.description).toBe("First")
})

test("changes made at once all land", async () => {
  const at = await place()
  await Promise.all(
    ["One", "Two", "Three", "Four"].map((description, i) =>
      BuffMemoryStore.turn(at, (store) => store.add({ id: `p${i}`, description })),
    ),
  )
  expect((await BuffMemoryStore.entries(at)).map((entry) => entry.description)).toEqual(["One", "Two", "Three", "Four"])
  expect((await index(at.dir)).split("\n").filter(Boolean)).toHaveLength(4)
})

// Переименование записи (#1137): номер тот же, файл — под новым именем; ссылки [[имя]] в других записях не переписываются.
test("an edit may rename a memory: the id stays, the file moves, a taken name gets a free one", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "memory-rename-"))
  const place = { dir, type: "user" as const }
  await BuffMemoryStore.turn(place, async (store) => {
    await store.add({ id: "a1", name: "tables", description: "Любит таблицы", body: "См. [[lists]]" })
    await store.add({ id: "a2", name: "lists", description: "Списки короткие" })
  })
  const done = await BuffMemoryStore.turn(place, (store) => store.edit("a2", { name: "Short lists" }))
  expect(done?.entry).toMatchObject({ id: "a2", name: "short-lists", description: "Списки короткие" })
  const names = (await readdir(dir)).filter((name) => name.endsWith(".md")).sort()
  expect(names).toEqual(["MEMORY.md", "short-lists.md", "tables.md"])
  expect(await readFile(path.join(dir, "MEMORY.md"), "utf8")).toContain("(short-lists.md)")
  expect(await readFile(path.join(dir, "tables.md"), "utf8")).toContain("[[lists]]")
  const clash = await BuffMemoryStore.turn(place, (store) => store.edit("a2", { name: "tables" }))
  expect(clash?.entry.name).not.toBe("tables")
  expect(clash?.entry.id).toBe("a2")
  // То же имя — ничего не двигается.
  const same = await BuffMemoryStore.turn(place, (store) => store.edit("a1", { name: "tables" }))
  expect(same?.entry.name).toBe("tables")
})

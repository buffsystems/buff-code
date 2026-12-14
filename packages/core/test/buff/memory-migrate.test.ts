// Переезд прежних заметок (#969) в каталог памяти (#1137): ничего не теряется, повтор ничего не
// делает, прежний файл остаётся как был.
import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffMemoryNotes } from "@opencode/schema/buff-memory-notes"
import { BuffMemoryMigrate } from "../../src/buff/memory-migrate"
import { BuffMemoryStore } from "../../src/buff/memory-store"

async function fixture(type: "user" | "project" = "project") {
  const root = await mkdtemp(path.join(os.tmpdir(), "memory-migrate-"))
  const place = { dir: path.join(root, "data", "memory", "shop"), type }
  const legacy = async (worktree: string, text: string) => {
    const file = path.join(root, worktree, "MEMORY.md")
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
    return file
  }
  const entries = () => BuffMemoryStore.entries(place)
  return { root, place, legacy, entries }
}

const WITH_IDS = [
  "- Цены всегда в рублях <!-- id:n1 at:2026-11-20T10:12:00.000Z chat:ses_1 -->",
  "- Дедлайн релиза 5 марта 2026 <!-- id:n2 at:2026-11-21T08:40:00.000Z -->",
  "",
].join("\n")

test("notes with ids keep id, date and chat; the type follows the scope; the old file is untouched", async () => {
  const f = await fixture()
  const file = await f.legacy("main", WITH_IDS)
  expect(await BuffMemoryMigrate.migrate(f.place, file)).toBe(2)
  expect(await f.entries()).toMatchObject([
    {
      id: "n1",
      type: "project",
      description: "Цены всегда в рублях",
      body: "",
      saved: "2026-11-20T10:12:00.000Z",
      chat: "ses_1",
    },
    { id: "n2", type: "project", description: "Дедлайн релиза 5 марта 2026", saved: "2026-11-21T08:40:00.000Z" },
  ])
  expect(await readFile(file, "utf8")).toBe(WITH_IDS)
  const account = await fixture("user")
  await BuffMemoryMigrate.migrate(account.place, await account.legacy("config", "- Отвечать кратко <!-- id:a1 -->\n"))
  expect((await account.entries())[0]).toMatchObject({ id: "a1", type: "user" })
})

test("lines written by hand get their id from the text, the same as before the move", async () => {
  const f = await fixture()
  const file = await f.legacy("main", "- Строка, дописанная руками\n* И вторая\n")
  await BuffMemoryMigrate.migrate(f.place, file)
  const entries = await f.entries()
  expect(entries.map((entry) => entry.description)).toEqual(["Строка, дописанная руками", "И вторая"])
  expect(entries.map((entry) => entry.id)).toEqual(
    (await import("@opencode/schema/buff-memory-notes")).BuffMemoryNotes.parse(await readFile(file, "utf8")).map(
      (n) => n.id,
    ),
  )
})

test("text that was not a list item is kept as a memory of its own; a bare heading is not", async () => {
  const f = await fixture()
  const file = await f.legacy(
    "main",
    "# Память\n\nЭто заметки для агента.\nПравить можно руками.\n\n- Факт <!-- id:n1 -->\n",
  )
  expect(await BuffMemoryMigrate.migrate(f.place, file)).toBe(2)
  const text = (await f.entries()).find((entry) => entry.id !== "n1")!
  expect(text.description).toBe("Это заметки для агента.")
  expect(text.body).toBe("Это заметки для агента.\nПравить можно руками.")
  const bare = await fixture()
  expect(
    await BuffMemoryMigrate.migrate(bare.place, await bare.legacy("main", "# Память\n\n- Факт <!-- id:n1 -->\n")),
  ).toBe(1)
})

test("a second run adds nothing — and a memory the person removed since does not come back", async () => {
  const f = await fixture()
  const file = await f.legacy("main", WITH_IDS)
  await BuffMemoryMigrate.migrate(f.place, file)
  const index = await readFile(path.join(f.place.dir, "MEMORY.md"), "utf8")
  expect(await BuffMemoryMigrate.migrate(f.place, file)).toBe(0)
  expect(await readFile(path.join(f.place.dir, "MEMORY.md"), "utf8")).toBe(index)
  await BuffMemoryStore.turn(f.place, (store) => store.remove("n1"))
  await BuffMemoryStore.turn(f.place, (store) => store.edit("n2", { description: "Дедлайн релиза 20 марта 2026" }))
  expect(await BuffMemoryMigrate.migrate(f.place, file)).toBe(0)
  expect((await f.entries()).map((entry) => [entry.id, entry.description])).toEqual([
    ["n2", "Дедлайн релиза 20 марта 2026"],
  ])
})

test("a line added to the old file later still arrives", async () => {
  const f = await fixture()
  const file = await f.legacy("main", WITH_IDS)
  await BuffMemoryMigrate.migrate(f.place, file)
  await writeFile(file, `${WITH_IDS}- Новая строка <!-- id:n3 -->\n`)
  expect(await BuffMemoryMigrate.migrate(f.place, file)).toBe(1)
  expect((await f.entries()).map((entry) => entry.id)).toEqual(["n1", "n2", "n3"])
})

test("two worktrees of one project: copies merge by id and by text, what differs is kept from both", async () => {
  const f = await fixture()
  const main = await f.legacy("main", WITH_IDS)
  const other = await f.legacy(
    "worktree",
    [
      "- Цены всегда в рублях <!-- id:n1 at:2026-11-20T10:12:00.000Z chat:ses_1 -->",
      "- дедлайн релиза 5 марта 2026. <!-- id:w7 -->",
      "- Только в этом дереве <!-- id:w8 -->",
      "",
    ].join("\n"),
  )
  expect(await BuffMemoryMigrate.migrate(f.place, main)).toBe(2)
  expect(await BuffMemoryMigrate.migrate(f.place, other)).toBe(1)
  expect((await f.entries()).map((entry) => entry.id)).toEqual(["n1", "n2", "w8"])
  // Убранное после переезда из одного дерева не возвращается из другого.
  const g = await fixture()
  await BuffMemoryMigrate.migrate(g.place, await g.legacy("main", WITH_IDS))
  await BuffMemoryStore.turn(g.place, (store) => store.remove("n1"))
  expect(await BuffMemoryMigrate.migrate(g.place, await g.legacy("worktree", WITH_IDS))).toBe(0)
  expect((await g.entries()).map((entry) => entry.id)).toEqual(["n2"])
})

test("a move that was cut short is finished by the next load, without doubles", async () => {
  const f = await fixture()
  const file = await f.legacy("main", WITH_IDS)
  await BuffMemoryMigrate.migrate(f.place, file)
  // Сбой до отметки «взято» и до записи оглавления: записи на диске есть, отметки и оглавления нет.
  await rm(path.join(f.place.dir, ".migrated.json"))
  await rm(path.join(f.place.dir, "MEMORY.md"))
  expect(await BuffMemoryMigrate.migrate(f.place, file)).toBe(0)
  expect((await f.entries()).map((entry) => entry.id)).toEqual(["n1", "n2"])
  expect((await readdir(f.place.dir)).filter((name) => name.endsWith(".md")).length).toBe(3)
  expect(JSON.parse(await readFile(path.join(f.place.dir, ".migrated.json"), "utf8"))[file]).toEqual(["n1", "n2"])
})

test("no old file, or an empty one: nothing is created", async () => {
  const f = await fixture()
  expect(await BuffMemoryMigrate.migrate(f.place, path.join(f.root, "nowhere", "MEMORY.md"))).toBe(0)
  expect(await BuffMemoryMigrate.migrate(f.place, await f.legacy("main", "\n"))).toBe(0)
  expect(await readdir(f.place.dir).catch(() => [])).toEqual([])
})

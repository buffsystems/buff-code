// Файлы памяти для настроек (#446): где они лежат для данного каталога.
import { expect, test } from "bun:test"
import { BuffMemoryFiles } from "../../src/buff/memory-files.js"

// #1137: every name the engine reads — ours, the personal one and the other client's — in every
// directory from the project's root down to the open one.
const NAMES = (directory: string): BuffMemoryFiles.Place[] => [
  { path: `${directory}/AGENTS.md`, scope: "project" },
  { path: `${directory}/.buff/AGENTS.md`, scope: "project" },
  { path: `${directory}/CLAUDE.md`, scope: "project", compat: true },
  { path: `${directory}/.claude/CLAUDE.md`, scope: "project", compat: true },
  { path: `${directory}/AGENTS.local.md`, scope: "project" },
  { path: `${directory}/CLAUDE.local.md`, scope: "project", compat: true },
]

test("the user's files, then the project's — from its root down to the open directory", () => {
  expect(
    BuffMemoryFiles.places({
      user: "/home/u/.config/buff",
      root: "/work/app",
      directory: "/work/app/packages/web",
      home: "/home/u",
      data: "/d",
    }),
  ).toEqual([
    { path: "/home/u/.config/buff/AGENTS.md", scope: "user" },
    { path: "/home/u/.claude/CLAUDE.md", scope: "user", compat: true },
    ...NAMES("/work/app"),
    ...NAMES("/work/app/packages"),
    ...NAMES("/work/app/packages/web"),
    { path: "/home/u/.config/buff/memory/MEMORY.md", scope: "user", notes: true },
    { path: `${BuffMemoryFiles.projectDir("/d", "/work/app")}/MEMORY.md`, scope: "project", notes: true },
  ])
})

test("a directory outside any project has only the user's file", () => {
  expect(BuffMemoryFiles.places({ user: "/home/u/.config/buff", root: "/work/app", directory: "/tmp/x", data: "/d" })).toEqual([
    { path: "/home/u/.config/buff/AGENTS.md", scope: "user" },
    { path: "/home/u/.config/buff/memory/MEMORY.md", scope: "user", notes: true },
  ])
})

test("what is shown: every file that exists, the two places one writes to first, and both indexes", () => {
  const places = BuffMemoryFiles.places({ user: "/u", root: "/p", directory: "/p/a/b", home: "/h", data: "/d" })
  const existing = new Set(["/p/a/b/AGENTS.md", "/p/AGENTS.local.md", "/p/CLAUDE.md", "/h/.claude/CLAUDE.md"])
  const index = `${BuffMemoryFiles.projectDir("/d", "/p")}/MEMORY.md`
  expect(BuffMemoryFiles.shown(places, existing).map((place) => place.path)).toEqual([
    "/u/AGENTS.md",
    "/h/.claude/CLAUDE.md",
    "/p/AGENTS.md",
    "/p/CLAUDE.md",
    "/p/AGENTS.local.md",
    "/p/a/b/AGENTS.md",
    "/u/memory/MEMORY.md",
    index,
  ])
  // The other client's names are not shown when the compatibility is off.
  expect(BuffMemoryFiles.shown(places, existing, "none").map((place) => place.path)).toEqual([
    "/u/AGENTS.md",
    "/p/AGENTS.md",
    "/p/AGENTS.local.md",
    "/p/a/b/AGENTS.md",
    "/u/memory/MEMORY.md",
    index,
  ])
})

// #969, #1137: память, которую ведёт агент, — оглавление MEMORY.md каталога памяти: у пользователя и
// у проекта. В доме пользователя (чат вне проекта) памяти проекта нет: всё, что запомнено там, —
// память аккаунта.
test("notes: the index of the user's memory and of the project's; a chat outside projects has the account's only", () => {
  const input = { user: "/home/u/.config/buff", root: "/home/u/projects/shop", directory: "/home/u/projects/shop", home: "/home/u", data: "/d" }
  expect(BuffMemoryFiles.notes(BuffMemoryFiles.places(input))).toEqual({
    account: "/home/u/.config/buff/memory/MEMORY.md",
    project: `${BuffMemoryFiles.projectDir("/d", "/home/u/projects/shop")}/MEMORY.md`,
  })
  const outside = BuffMemoryFiles.places({ ...input, root: "/home/u", directory: "/home/u" })
  expect(BuffMemoryFiles.notes(outside)).toEqual({ account: "/home/u/.config/buff/memory/MEMORY.md" })
})

test("both indexes are shown before they exist: selecting one creates it", () => {
  const places = BuffMemoryFiles.places({ user: "/u", root: "/p", directory: "/p", data: "/d" })
  const index = `${BuffMemoryFiles.projectDir("/d", "/p")}/MEMORY.md`
  expect(BuffMemoryFiles.shown(places, new Set()).map((place) => place.path)).toEqual([
    "/u/AGENTS.md",
    "/p/AGENTS.md",
    "/u/memory/MEMORY.md",
    index,
  ])
})

// Где лежит память: аккаунта — в конфигурации, проекта — в данных Buff, одна на все рабочие деревья.
test("project memory lives in the user's Buff data, keyed by the project's main directory", () => {
  const where = { user: "/home/u/.config/buff", data: "/home/u/.local/share/buff", home: "/home/u" }
  const main = BuffMemoryFiles.dirs({
    ...where,
    root: "/work/shop",
    directory: "/work/shop/src",
    canonical: "/work/shop",
  })
  const tree = BuffMemoryFiles.dirs({
    ...where,
    root: "/work/wt-shop",
    directory: "/work/wt-shop",
    canonical: "/work/shop",
  })
  expect(main.account).toBe("/home/u/.config/buff/memory")
  expect(main.project).toMatch(/^\/home\/u\/\.local\/share\/buff\/memory\/shop-[0-9a-f]{12}$/)
  expect(tree.project).toBe(main.project!)
  const plain = BuffMemoryFiles.dirs({ ...where, root: "/tmp/Заметки", directory: "/tmp/Заметки" })
  expect(plain.project).toMatch(/\/memory\/заметки-[0-9a-f]{12}$/)
  expect(plain.project).not.toBe(main.project)
  expect(BuffMemoryFiles.dirs({ ...where, root: "/home/u", directory: "/home/u" })).toEqual({ account: main.account })
  expect(
    BuffMemoryFiles.legacy({ ...where, root: "/work/wt-shop", directory: "/work/wt-shop", canonical: "/work/shop" }),
  ).toEqual({
    account: "/home/u/.config/buff/MEMORY.md",
    project: "/work/wt-shop/MEMORY.md",
  })
})

// Выключатели (#446, #969): что было выключено у прежнего файла, выключено и у нового места.
test("the switches of the old notes files move to the new places; nothing off turns on", () => {
  const off = new Set(["*", "/work/shop/MEMORY.md", "/work/shop/AGENTS.md", "project:p1:account"])
  const moved = BuffMemoryFiles.rekey(off, [
    ["/home/u/.config/buff/MEMORY.md", "/home/u/.config/buff/memory/MEMORY.md"],
    ["/work/shop/MEMORY.md", "/data/memory/shop-1/MEMORY.md"],
    [undefined, undefined],
  ])
  expect(moved).toEqual({ off: ["/data/memory/shop-1/MEMORY.md"], forget: ["/work/shop/MEMORY.md"] })
  expect(
    BuffMemoryFiles.rekey(new Set(["/data/memory/shop-1/MEMORY.md"]), [
      ["/work/shop/MEMORY.md", "/data/memory/shop-1/MEMORY.md"],
    ]),
  ).toEqual({
    off: [],
    forget: [],
  })
})

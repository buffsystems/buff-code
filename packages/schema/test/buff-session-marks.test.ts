// Отметки сессий (#452): закрепление, архив, группы — и как из них складывается список.
import { describe, expect, test } from "bun:test"
import { BuffI18n } from "../src/buff-i18n.js"
import { BuffSessionMarks as Marks } from "../src/buff-session-marks.js"

const day = 24 * 60 * 60 * 1000
const now = Date.UTC(2026, 9, 2, 12, 0, 0)
const session = (id: string, updated: number, title = id) => ({ id, title, updated })

describe("changing the marks", () => {
  test("pin and unpin", () => {
    const pinned = Marks.apply(Marks.EMPTY, { type: "pin", sessionID: "a", on: true })
    expect(pinned.pinned).toEqual(["a"])
    expect(Marks.apply(pinned, { type: "pin", sessionID: "a", on: true }).pinned).toEqual(["a"])
    expect(Marks.apply(pinned, { type: "pin", sessionID: "a", on: false }).pinned).toEqual([])
  })

  test("archiving takes a session off the pins — an archived session is out of sight", () => {
    const pinned = Marks.apply(Marks.EMPTY, { type: "pin", sessionID: "a", on: true })
    const archived = Marks.apply(pinned, { type: "archive", sessionID: "a", on: true })
    expect(archived).toMatchObject({ pinned: [], archived: ["a"] })
    expect(Marks.apply(archived, { type: "archive", sessionID: "a", on: false }).archived).toEqual([])
  })

  test("a group is made, renamed, recoloured, filled and removed — its sessions stay", () => {
    const made = Marks.apply(Marks.EMPTY, { type: "group.save", group: { id: "g1", name: "Выпуск", color: "blue" } })
    const filled = Marks.apply(made, { type: "group.assign", sessionID: "a", groupID: "g1" })
    expect(filled.membership).toEqual({ a: "g1" })
    const renamed = Marks.apply(filled, { type: "group.save", group: { id: "g1", name: "Выпуск 2", color: "green" } })
    expect(renamed.groups).toEqual([{ id: "g1", name: "Выпуск 2", color: "green" }])
    expect(Marks.apply(renamed, { type: "group.assign", sessionID: "a" }).membership).toEqual({})
    expect(Marks.apply(renamed, { type: "group.remove", groupID: "g1" })).toMatchObject({ groups: [], membership: {} })
  })

  test("a group needs a name; an unknown group takes no sessions", () => {
    expect(Marks.problem({ type: "group.save", group: { id: "g", name: " ", color: "blue" } }, Marks.EMPTY)).toBe(
      "Name the group.",
    )
    expect(Marks.problem({ type: "group.assign", sessionID: "a", groupID: "нет" }, Marks.EMPTY)).toBe("No such group.")
    expect(Marks.problem({ type: "pin", sessionID: "a", on: true }, Marks.EMPTY)).toBeUndefined()
  })
})

// #1241: свой значок чата — эмодзи, цветной значок или никакого.
describe("a chat's own icon", () => {
  const fire: Marks.Icon = { type: "emoji", emoji: "🔥" }
  const bug: Marks.Icon = { type: "lucide", name: "Bug", color: "red" }

  test("set, replaced, taken off and brought back to the stock one", () => {
    const set = Marks.apply(Marks.EMPTY, { type: "icon", sessionID: "a", icon: fire })
    expect(set.icons).toEqual({ a: fire })
    expect(Marks.apply(set, { type: "icon", sessionID: "a", icon: bug }).icons).toEqual({ a: bug })
    expect(Marks.apply(set, { type: "icon", sessionID: "a", icon: { type: "none" } }).icons).toEqual({
      a: { type: "none" },
    })
    expect(Marks.apply(set, { type: "icon", sessionID: "a" }).icons).toEqual({})
  })

  test("one emoji and a real icon name only", () => {
    const problem = (icon: Marks.Icon) => Marks.problem({ type: "icon", sessionID: "a", icon }, Marks.EMPTY)
    for (const emoji of ["🔥", "❤️", "👩‍💻", "👍🏽", "🇷🇺", "1️⃣"]) expect(problem({ type: "emoji", emoji })).toBeUndefined()
    for (const emoji of ["", "a", "1", "🔥🔥", "🔥 x"]) expect(problem({ type: "emoji", emoji })).toBe("Choose one emoji.")
    expect(problem(bug)).toBeUndefined()
    expect(problem({ type: "lucide", name: "../x", color: "red" })).toBe("No such icon.")
    expect(problem({ type: "none" })).toBeUndefined()
  })

  test("a row's marks: its place among the pinned and its icon", () => {
    const state: Marks.State = { ...Marks.EMPTY, pinned: ["b", "a"], icons: { a: fire, c: bug } }
    expect(Marks.markOf(state, "a")).toEqual({ pinned: true, pinOrder: 1, icon: fire })
    expect(Marks.markOf(state, "c")).toEqual({ icon: bug })
    expect(Marks.markOf(state, "x")).toEqual({})
    expect(Marks.markOf(undefined, "a")).toEqual({})
  })

  test("unpinning tells of those below too; an archived chat leaves the pins", () => {
    const state: Marks.State = { ...Marks.EMPTY, pinned: ["a", "b", "c"] }
    const changed = (change: Marks.Change) => Marks.remarked(state, Marks.apply(state, change))
    expect(changed({ type: "pin", sessionID: "b", on: false })).toEqual(["b", "c"])
    expect(changed({ type: "archive", sessionID: "c", on: true })).toEqual(["c"])
    expect(changed({ type: "icon", sessionID: "z", icon: fire })).toEqual(["z"])
    expect(changed({ type: "pin", sessionID: "a", on: true })).toEqual([])
  })
})

// #1263: недавно выбранные значки — одни на все клиенты.
describe("the icons picked lately", () => {
  const emoji = (text: string): Marks.Icon => ({ type: "emoji", emoji: text })
  const lucide = (name: string, color: Marks.IconColor = "red"): Marks.Icon => ({ type: "lucide", name, color })
  const pick = (state: Marks.State, icon?: Marks.Icon, sessionID = "a") =>
    Marks.apply(state, { type: "icon", sessionID, ...(icon ? { icon } : {}) })

  test("the last one first, each once; an icon keeps its last colour", () => {
    const state = [emoji("🔥"), lucide("Bug"), emoji("🚀"), emoji("🔥"), lucide("Bug", "blue")].reduce(
      (all, icon) => pick(all, icon),
      Marks.EMPTY,
    )
    expect(Marks.recentIcons(state)).toEqual([lucide("Bug", "blue"), emoji("🔥"), emoji("🚀")])
  })

  test("taking an icon off leaves them as they were", () => {
    const state = pick(Marks.EMPTY, emoji("🔥"))
    expect(Marks.recentIcons(pick(state, { type: "none" }))).toEqual([emoji("🔥")])
    expect(Marks.recentIcons(pick(state))).toEqual([emoji("🔥")])
  })

  test("so many of each kind: one kind does not push the other out", () => {
    const names = Array.from({ length: Marks.RECENT_ICONS + 3 }, (_, at) => `I${at}`)
    const state = names.reduce((all, name) => pick(all, lucide(name)), pick(Marks.EMPTY, emoji("🔥")))
    const recent = Marks.recentIcons(state)
    expect(recent).toHaveLength(Marks.RECENT_ICONS + 1)
    expect(recent[0]).toEqual(lucide(names.at(-1)!))
    expect(recent.at(-1)).toEqual(emoji("🔥"))
  })

  test("before the first pick — the icons the chats already wear, and a pick joins them", () => {
    const old: Marks.State = {
      ...Marks.EMPTY,
      icons: { a: emoji("🔥"), b: { type: "none" }, c: lucide("Bug"), d: emoji("🔥") },
    }
    expect(Marks.recentIcons(old)).toEqual([emoji("🔥"), lucide("Bug")])
    expect(Marks.recentIcons(pick(old, emoji("🚀"), "a"))).toEqual([emoji("🚀"), emoji("🔥"), lucide("Bug")])
    expect(Marks.recentIcons(Marks.EMPTY)).toEqual([])
  })
})

describe("the list", () => {
  const sessions = [
    session("today", now - 1000),
    session("yesterday", now - day),
    session("old", now - 5 * day),
    session("pinned", now - 9 * day),
    session("grouped", now - 2 * day),
    session("gone", now - 3 * day),
  ]
  const marks: Marks.State = {
    pinned: ["pinned"],
    archived: ["gone"],
    groups: [{ id: "g1", name: "Выпуск", color: "blue" }],
    membership: { grouped: "g1" },
  }
  const shape = (sections: Marks.Section<{ id: string }>[]) =>
    sections.map((section) => [section.title, section.items.map((item) => item.id)])

  test("setup sessions have their own section, kept out of pins, groups and time (#765)", () => {
    const withSetup = [
      ...sessions,
      { ...session("setup-new", now - 500), setup: true },
      { ...session("setup-old", now - 7 * day), setup: true },
    ]
    const both: Marks.State = {
      ...marks,
      pinned: ["pinned", "setup-new"],
      membership: { grouped: "g1", "setup-old": "g1" },
    }
    expect(shape(Marks.sections(withSetup, both, now))).toEqual([
      ["Pinned", ["pinned"]],
      ["Self-setup", ["setup-new", "setup-old"]],
      ["Выпуск", ["grouped"]],
      ["Today", ["today"]],
      ["Yesterday", ["yesterday"]],
      ["Earlier", ["old"]],
    ])
    // Пустой раздел виден — это вход в режим; при поиске без совпадений он пропадает.
    expect(shape(Marks.sections(sessions, marks, now))[1]).toEqual(["Self-setup", []])
    expect(shape(Marks.sections(withSetup, marks, now, "setup-old"))).toEqual([["Self-setup", ["setup-old"]]])
  })

  test("pinned first, then groups, then by time; archived are out", () => {
    expect(shape(Marks.sections(sessions, marks, now))).toEqual([
      ["Pinned", ["pinned"]],
      ["Self-setup", []],
      ["Выпуск", ["grouped"]],
      ["Today", ["today"]],
      ["Yesterday", ["yesterday"]],
      ["Earlier", ["old"]],
    ])
  })

  // #1031: «Недавние» окна как в Claude Code — один плоский список, свежее изменение выше; работающие
  // и ждущие остаются на своём месте по времени (их видно по значку), без проектов и дней.
  test("recents: pinned, setup, groups, then the rest flat, newest first — the running are not lifted", () => {
    const sections = Marks.sections(sessions, marks, now, "", true)
    expect(shape(sections)).toEqual([
      ["Pinned", ["pinned"]],
      ["Self-setup", []],
      ["Выпуск", ["grouped"]],
      ["Recent", ["today", "yesterday", "old"]],
    ])
    expect(sections.map((section) => section.kind)).toEqual(["pinned", "setup", "group", "recent"])
  })

  test("recents: nothing left — no Recent section", () => {
    const only = sessions.filter((item) => item.id === "pinned" || item.id === "grouped")
    expect(shape(Marks.sections(only, marks, now, "", true)).map(([title]) => title)).toEqual([
      "Pinned",
      "Self-setup",
      "Выпуск",
    ])
  })

  test("a pinned session of a group shows among the pinned only", () => {
    const both = { ...marks, pinned: ["pinned", "grouped"] }
    expect(shape(Marks.sections(sessions, both, now)).slice(0, 3)).toEqual([
      ["Pinned", ["pinned", "grouped"]],
      ["Self-setup", []],
      ["Выпуск", []],
    ])
  })

  test("the archive is its own list, newest first", () => {
    expect(Marks.archive(sessions, marks).map((item) => item.id)).toEqual(["gone"])
  })

  // #470, как в ZCode: побочный диалог живёт во вкладке своей сессии — в списках его нет, даже в архиве.
  test("a side conversation is in no list — not even the archive", () => {
    const withSide = [...sessions, session("side", now - 500)]
    const sides: Marks.State = { ...marks, archived: ["gone", "side"], sides: ["side"] }
    const ids = Marks.sections(withSide, sides, now).flatMap((section) => section.items.map((item) => item.id))
    expect(ids).not.toContain("side")
    expect(Marks.archive(withSide, sides).map((item) => item.id)).toEqual(["gone"])
    expect(Marks.hidden(sides)).toEqual(new Set(["gone", "side"]))
    expect(Marks.isSide(sides, "side")).toBe(true)
    expect(Marks.isSide(marks, "side")).toBe(false)
  })

  test("a search looks through titles and keeps the sections", () => {
    expect(shape(Marks.sections(sessions, marks, now, "PIN"))).toEqual([["Pinned", ["pinned"]]])
  })
})

describe("the state of a session — in a word", () => {
  test("what needs the person comes first", () => {
    expect(Marks.status({ permission: true, running: true })).toEqual({
      kind: "permission",
      label: "Waiting for permission",
    })
    expect(Marks.status({ question: true })).toEqual({ kind: "question", label: "Waiting for an answer" })
    expect(Marks.status({ running: true, unread: true })).toEqual({ kind: "running", label: "Running" })
    expect(Marks.status({ failed: true, unread: true })).toEqual({ kind: "failed", label: "Error" })
    expect(Marks.status({ running: true, background: true })).toEqual({ kind: "running", label: "Running" })
    expect(Marks.status({ background: true, unread: true, done: true })).toEqual({
      kind: "background",
      label: "Waiting for a background task",
    })
    expect(Marks.status({ unread: true })).toEqual({ kind: "unread", label: "Unread" })
    expect(Marks.status({})).toBeUndefined()
  })

  // #1031: значок перед чатом — и у завершённого: прочитанный ответ «готов», прерванный «остановлен».
  test("a finished turn: unread first, then stopped, then done", () => {
    expect(Marks.status({ unread: true, stopped: true })).toEqual({ kind: "unread", label: "Unread" })
    expect(Marks.status({ stopped: true, done: true })).toEqual({ kind: "stopped", label: "Stopped" })
    expect(Marks.status({ done: true })).toEqual({ kind: "done", label: "Done" })
    expect(Marks.status({ running: true, done: true })).toEqual({ kind: "running", label: "Running" })
  })
})

// #472: подписи схемы — английские исходные строки, и у каждой есть русский перевод.
test("every label and message has a Russian translation", () => {
  const kinds = ["permission", "question", "running", "failed", "unread", "stopped", "done"] as const
  const labels = kinds.map((kind) => Marks.status({ [kind]: true })!.label)
  const titles = ["Today", "Yesterday", "Earlier", "Pinned", "Recent"]
  const problems = [
    Marks.problem({ type: "group.save", group: { id: "g", name: " ", color: "blue" } }, Marks.EMPTY)!,
    Marks.problem({ type: "group.assign", sessionID: "a", groupID: "missing" }, Marks.EMPTY)!,
    Marks.problem({ type: "icon", sessionID: "a", icon: { type: "emoji", emoji: "a" } }, Marks.EMPTY)!,
    Marks.problem({ type: "icon", sessionID: "a", icon: { type: "lucide", name: "-", color: "red" } }, Marks.EMPTY)!,
  ]
  for (const text of [...labels, ...titles, ...problems]) expect(BuffI18n.t("ru", text)).not.toBe(text)
})

import { expect, test } from "bun:test"
import type { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { foldRunSections, isRuns, type Entry } from "./runs"

type Item = { id: string; run?: { automation: string; title: string } }
const chat = (id: string): Item => ({ id })
const run = (id: string, automation: string, title = automation): Item => ({ id, run: { automation, title } })
const section = (
  key: string,
  kind: BuffSessionMarks.Section<Item>["kind"],
  items: Item[],
): BuffSessionMarks.Section<Item> => ({ key, title: key, kind, items })
const ids = (items: readonly Entry<Item>[]) =>
  items.map((item) => (isRuns(item) ? `${item.id}[${item.runs.map((r) => r.id).join(",")}]` : item.id))

// #1100: запуски одной автоматизации — одна строка в дне последнего запуска, в любом числе дней.
test("an automation's runs are one row, in the day of the newest", () => {
  const out = foldRunSections([
    section("today", "time", [run("r3", "mail"), chat("a")]),
    section("yesterday", "time", [run("r2", "mail"), run("c1", "ci"), chat("b")]),
    section("older", "time", [run("r1", "mail")]),
  ])
  expect(out.map((s) => [s.key, ids(s.items)])).toEqual([
    ["today", ["mail[r3,r2,r1]", "a"]],
    ["yesterday", ["ci[c1]", "b"]],
  ])
})

test("a day left with nothing but folded runs goes; the name is the newest run's", () => {
  const out = foldRunSections([
    section("today", "time", [run("r2", "mail", "Почта v2")]),
    section("older", "time", [run("r1", "mail", "Почта")]),
  ])
  expect(out.map((s) => s.key)).toEqual(["today"])
  const [group] = out[0]!.items
  expect(isRuns(group!) && group.title).toBe("Почта v2")
})

test("pinned chats and the person's groups keep their runs one by one", () => {
  const out = foldRunSections([
    section("pinned", "pinned", [run("r9", "mail")]),
    section("group:g", "group", [run("r8", "mail")]),
    section("recent", "recent", [run("r7", "mail"), run("r6", "mail")]),
  ])
  expect(out.map((s) => [s.key, ids(s.items)])).toEqual([
    ["pinned", ["r9"]],
    ["group:g", ["r8"]],
    ["recent", ["mail[r7,r6]"]],
  ])
})

test("an empty group the person made stays", () => {
  const out = foldRunSections([section("group:g", "group", [])])
  expect(out.map((s) => s.key)).toEqual(["group:g"])
})

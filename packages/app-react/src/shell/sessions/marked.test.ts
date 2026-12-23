import { expect, test } from "bun:test"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { pinnedRows, rowsWithIcon, usedIcons } from "./marked"
import type { Row } from "./rows"

const row = (id: string, updated: number, directory = "/home"): Row => ({
  id,
  title: id,
  updated,
  setup: false,
  session: { id, location: { directory } } as unknown as Row["session"],
})
const rocket = { type: "emoji", emoji: "🚀" } as const
const rows = [row("a", 1), row("b", 2, "/shop"), row("c", 3, "/site"), row("d", 4)]
const marks: BuffSessionMarks.State = {
  ...BuffSessionMarks.EMPTY,
  pinned: ["c", "gone", "a"],
  archived: ["d"],
  icons: { a: rocket, b: rocket, c: { type: "none" }, d: rocket },
}

test("the pinned of every project stand in the order they were pinned", () => {
  expect(pinnedRows(rows, marks).map((item) => item.id)).toEqual(["c", "a"])
})

test("an icon in use is counted over the chats in sight; no icon and the archived are not", () => {
  expect(usedIcons(rows, marks)).toEqual([{ key: expect.any(String), icon: rocket, count: 2 }])
  expect(usedIcons(rows, BuffSessionMarks.EMPTY)).toEqual([])
})

test("one icon leaves its chats of every project, the last changed first", () => {
  const key = usedIcons(rows, marks)[0]!.key
  expect(rowsWithIcon(rows, marks, key).map((item) => item.id)).toEqual(["b", "a"])
})

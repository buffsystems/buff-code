// What the person's marks make of the chats' lists (#1241): the pinned of every project stand first
// and once, and one icon leaves its chats alone. Pure.

import { chatIconKey, usedChatIcons, type UsedIcon } from "@buff/ui/sidebar"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import type { Row } from "./rows"

/** The chats the lists show at all: neither archived nor side conversations. */
const shown = (rows: readonly Row[], marks: BuffSessionMarks.State) => {
  const hidden = BuffSessionMarks.hidden(marks)
  return rows.filter((row) => !hidden.has(row.id))
}

/** The pinned chats in the order they were pinned, whatever project they are of. */
export function pinnedRows(rows: readonly Row[], marks: BuffSessionMarks.State): Row[] {
  const byID = new Map(shown(rows, marks).map((row) => [row.id, row]))
  return marks.pinned.flatMap((id) => byID.get(id) ?? [])
}

/** The icons in use, each with how many chats carry it. */
export const usedIcons = (rows: readonly Row[], marks: BuffSessionMarks.State): UsedIcon[] =>
  usedChatIcons(
    shown(rows, marks).map((row) => {
      const icon = marks.icons?.[row.id]
      return icon ? { icon } : {}
    }),
  )

/** The chats of one icon from every project, the last changed first. */
export const rowsWithIcon = (rows: readonly Row[], marks: BuffSessionMarks.State, key: string): Row[] =>
  shown(rows, marks)
    .filter((row) => {
      const icon = marks.icons?.[row.id]
      return icon !== undefined && chatIconKey(icon) === key
    })
    .toSorted((a, b) => b.updated - a.updated)

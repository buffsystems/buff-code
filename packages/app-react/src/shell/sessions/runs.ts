// An automation's runs in the window's chats (#1100): one row per automation, standing where its
// newest run is — in that run's day — and keeping its name; the pinned chats and the person's own
// groups keep the runs one by one, as the person put them.

import type { BuffSessionMarks } from "@opencode/schema/buff-session-marks"

type Runnable = { id: string; run?: { automation: string; title: string } }

/** An automation's runs, newest first. */
export interface Runs<Item> {
  readonly id: string
  readonly title: string
  readonly runs: Item[]
}

export type Entry<Item> = Item | Runs<Item>

export const isRuns = <Item>(entry: Entry<Item>): entry is Runs<Item> =>
  typeof entry === "object" && entry !== null && "runs" in entry

/** The sections, each newest first and the days newest first, with the runs folded. */
export function foldRunSections<Item extends Runnable>(
  sections: readonly BuffSessionMarks.Section<Item>[],
): BuffSessionMarks.Section<Entry<Item>>[] {
  const groups = new Map<string, Runs<Item>>()
  return sections.flatMap((section): BuffSessionMarks.Section<Entry<Item>>[] => {
    if (section.kind !== "time" && section.kind !== "recent") return [section]
    const items = section.items.flatMap((item): Entry<Item>[] => {
      const automation = item.run?.automation
      if (automation === undefined) return [item]
      const group = groups.get(automation)
      if (group) {
        group.runs.push(item)
        return []
      }
      const made = { id: automation, title: item.run?.title ?? "", runs: [item] }
      groups.set(automation, made)
      return [made]
    })
    return items.length ? [{ ...section, items }] : []
  })
}

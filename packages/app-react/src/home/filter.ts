// A project's page (#1031): its chats narrowed to the running, those needing the person, or the
// archived ones — each filter with its count.

import type { BuffSessionMarks } from "@opencode/schema/buff-session-marks"

export type ProjectFilter = "all" | "running" | "action" | "archive"

export const PROJECT_FILTERS: readonly { value: ProjectFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "running", label: "Running now" },
  { value: "action", label: "Needs action" },
  { value: "archive", label: "Archived" },
]

type Kind = BuffSessionMarks.StatusKind | undefined

/** Whether a chat of this state belongs to the filter; the archive is chosen by the marks instead. */
export function matchesFilter(filter: ProjectFilter, kind: Kind): boolean {
  if (filter === "running") return kind === "running"
  if (filter === "action") return kind === "permission" || kind === "question"
  return true
}

export function filterCounts(ids: readonly string[], kindOf: (id: string) => Kind, archived: number) {
  return {
    all: ids.length,
    running: ids.filter((id) => matchesFilter("running", kindOf(id))).length,
    action: ids.filter((id) => matchesFilter("action", kindOf(id))).length,
    archive: archived,
  }
}

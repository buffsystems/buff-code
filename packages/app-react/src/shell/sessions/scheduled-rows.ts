// The Scheduled section of Recents (#1031, like Claude Code): the automations in the order a person
// needs them — a run going or waiting for them first, then the nearest due, the paused last; a run
// that failed sinks below the healthy ones but keeps its mark.

import type { BuffAutomation } from "@opencode/schema/buff-automation"
import type { BuffSessionMarks } from "@opencode/schema/buff-session-marks"

export type ScheduledRow = { automation: BuffAutomation.Automation; status?: BuffSessionMarks.StatusKind }

const STATUS: Partial<Record<BuffAutomation.RunStatus, BuffSessionMarks.StatusKind>> = {
  running: "running",
  waiting: "permission",
  failed: "failed",
}

export function scheduledRows(automations: readonly BuffAutomation.Automation[]): ScheduledRow[] {
  const rank = (row: ScheduledRow) =>
    row.automation.paused ? 3 : row.status === "running" || row.status === "permission" ? 0 : row.status ? 2 : 1
  return automations
    .map((automation) => ({ automation, status: automation.last ? STATUS[automation.last.status] : undefined }))
    .toSorted((a, b) => rank(a) - rank(b) || a.automation.next - b.automation.next)
}

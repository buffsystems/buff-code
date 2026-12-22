// What a chat's row shows of its state (#1066): the shared icon before the name, and the words for a
// state worth hearing.

import type { BuffI18n } from "@opencode/schema/buff-i18n"
import type { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { STATE } from "./status"

export function rowState(status: ReturnType<typeof BuffSessionMarks.status>, t: (text: string) => string) {
  if (!status) return {}
  const state = STATE[status.kind]
  return state === "done" ? { state } : { state, stateLabel: t(status.label) }
}

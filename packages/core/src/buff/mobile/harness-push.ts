// Buff (#1138): перенос настроек Claude Code и Codex — событием сопряжённым телефонам. Событие несёт
// саму запись: ход переноса чатов целиком или данный где-то ответ — телефон не переспрашивает.
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import type { BuffHarnessImportService } from "../harness-import-service.js"

export const HARNESS_STREAM = "bc.harness"

export type HarnessRecord =
  | { type: "chats"; job: BuffHarnessImport.Chats }
  | { type: "answered"; scope: BuffHarnessImport.Scope; projectID?: string; answer: BuffHarnessImport.Answer }

/** Запись события для телефона из изменения службы переноса. */
export function harnessRecord(change: BuffHarnessImportService.Change): HarnessRecord {
  if (change.type === "chats") return { type: "chats", job: change.job }
  return {
    type: "answered",
    scope: change.scope,
    ...(change.projectID ? { projectID: change.projectID } : {}),
    answer: change.answer,
  }
}

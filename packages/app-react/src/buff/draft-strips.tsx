// Buff's pieces on the new-session draft (#584), as the Solid draft view shows them, for the
// draft's server and directory: «no model» (#457), a git too old for snapshots (#495) and the
// Windows command-line tools being fetched (#1135) and the Claude Code and Codex chats coming over (#1138) above the composer, the working context (#391) after the project and the organization's balance (#455) at
// the end of the project row.

import { useDraft } from "../new-session/context"
import { BuffBalanceChip } from "./billing/billing"
import { BuffContextChip } from "./context/chip"
import { BuffNoModelStrip } from "./no-model/strip"
import { BuffSnapshotGitStrip } from "./snapshot-git/strip"
import { BuffWindowsToolsStrip } from "./windows-tools/strip"
import { BuffHarnessProgress } from "./harness-import/use-harness"
import "./bar.css"

export function DraftStrips() {
  const draft = useDraft()
  return (
    <div className="buff-bars">
      <BuffNoModelStrip server={draft.server} directory={draft.directory} />
      <BuffSnapshotGitStrip server={draft.server} directory={draft.directory} />
      <BuffWindowsToolsStrip server={draft.server} />
      <BuffHarnessProgress server={draft.server} />
    </div>
  )
}

export function DraftChips() {
  const draft = useDraft()
  return (
    <>
      <BuffContextChip server={draft.server} directory={draft.directory} />
    </>
  )
}

export function DraftBalance() {
  const draft = useDraft()
  return <BuffBalanceChip server={draft.server} directory={draft.directory} />
}

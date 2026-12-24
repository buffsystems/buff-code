// Buff's pieces on the new-session draft (#584), above the composer, for the draft's server and
// directory: the offer to sign in or «no model» (#457, #1238), the letters about features (#978), a git too old for snapshots (#495),
// the Windows command-line tools being fetched (#1135) and the Claude Code and Codex chats coming
// over (#1138).

import { useDraft } from "../new-session/context"
import { NewsOffer } from "./news/offer"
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
      <NewsOffer key={draft.server.key} server={draft.server} directory={draft.directory} />
      <BuffSnapshotGitStrip server={draft.server} directory={draft.directory} />
      <BuffWindowsToolsStrip server={draft.server} />
      <BuffHarnessProgress server={draft.server} />
    </div>
  )
}

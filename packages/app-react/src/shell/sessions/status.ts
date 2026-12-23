// A chat's state in a word (#922, #1031): what needs the person, running, or how its last turn ended.
// The sidebar's Recents and a project's page on Home read it the same way.

import { sessionFormRequest, sessionPermissionRequest } from "@opencode/app/react-reuse/session-request-tree"
import type { SessionInfo } from "@opencode/client/promise"
import type { ChatState } from "@buff/ui/sidebar"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { resolveRoot } from "../../core/data/family"
import type { DataState } from "../../core/data/state"
import { finished, unreadSince } from "./rows"

const UNREAD_SINCE = unreadSince(typeof localStorage === "undefined" ? undefined : localStorage, Date.now())

/** Its subagents' requests count, they wait on the main session. A finished turn shows unread until
 *  viewed, else how it ended; `background` — its background task still goes, it will go on by itself. */
export function sessionStatus(
  state: DataState,
  session: SessionInfo,
  autoApprove: boolean,
  current: boolean,
  background = false,
) {
  const sessionID = session.id
  const family = [...new Set([sessionID, ...(state.session.family[sessionID] ?? [])])].flatMap((id) => {
    const info = state.session.info[id]
    return info ? [info] : []
  })
  return BuffSessionMarks.status({
    permission: !autoApprove && !!sessionPermissionRequest(family, state.session.permission, sessionID),
    question: !!sessionFormRequest(family, state.session.form, sessionID),
    running: [sessionID, ...family.map((item) => item.id)].some((id) => state.session.active[id] === "running"),
    background,
    ...finished(session, current, UNREAD_SINCE),
  })
}

/** The chats the AI is answering in right now (#1231); one that waits for the person is not. */
export function workingChats(state: DataState, autoApprove: boolean): string[] {
  const roots = new Set(
    Object.keys(state.session.active)
      .filter((id) => state.session.active[id] === "running")
      .map((id) => resolveRoot(state, id)),
  )
  return [...roots].filter((id) => {
    const session = state.session.info[id]
    return !!session && sessionStatus(state, session, autoApprove, false)?.kind === "running"
  })
}

/** A chat's state as the shared icon shows it. */
export const STATE: Record<BuffSessionMarks.StatusKind, ChatState> = {
  running: "running",
  permission: "waiting",
  question: "waiting",
  failed: "error",
  background: "background",
  unread: "unread",
  stopped: "done",
  done: "done",
}

// When the line "Working" stands under the latest turn: while it runs and no row of it shows that.

import { Timeline } from "@opencode/session-ui/timeline/projection"
import type { DataState } from "../../core/data/state"
import type { BackgroundTask } from "./background"
import { findMessage } from "./context"
import type { TimelineProjection } from "./projection"

export function showWorking(state: DataState, sessionID: string, projection: TimelineProjection, background: BackgroundTask[]) {
  const backgrounded = new Set(background.map((task) => task.id))
  if (state.session.active[sessionID] !== "running") return false
  if (state.session.permission[sessionID]?.length || state.session.form[sessionID]?.length) return false
  const active = projection.activeMessageID
  if (!active) return false
  const id = projection.assistantMessagesByParent.get(active)?.at(-1)?.id
  const found = id ? findMessage(state, sessionID, id) : undefined
  const assistant = found?.type === "assistant" ? found : undefined
  if (assistant?.retry) return false
  // Pending steers still project under the previous response until delivery. Its error must not
  // hide feedback for a newly submitted prompt.
  const steering = (state.session.pending[sessionID] ?? []).some(
    (item) => item.type === "user" && item.delivery === "steer",
  )
  if (assistant?.error && !steering) return false
  const content = assistant?.content.at(-1)
  if (
    assistant?.time.completed === undefined &&
    assistant?.time.streamed === undefined &&
    content?.type === "text" &&
    content.text.trim()
  )
    return false
  return !projection.rows.some((row) => {
    if (row.userMessageID !== active) return false
    if (row._tag === "Thinking") return true
    if (row._tag === "Notice") {
      const message = findMessage(state, sessionID, row.messageID)
      return message?.type === "compaction" && message.status === "running"
    }
    if (row._tag !== "AssistantPart") return false
    // The head of the turn's last group of work says "Working" itself, with its details.
    if (row.group.type === "context" && row.group.key === projection.lastAssistantGroupKey.get(active)) return true
    return (row.group.type === "part" ? [row.group.ref] : row.group.refs).some((ref) => {
      const content = Timeline.resolveContent(findMessage(state, sessionID, ref.messageID), ref.partID)
      if (content?.type !== "tool") return false
      if (content.state.status === "streaming" || content.state.status === "running") return true
      // A group's head does not tell of background work; a call's own row does.
      if (row.group.type === "context") return false
      const metadata = "metadata" in content.state ? content.state.metadata : undefined
      const taskID = metadata?.[content.name === "subagent" ? "sessionID" : "shellID"]
      return backgrounded.has(content.id) || (typeof taskID === "string" && backgrounded.has(taskID))
    })
  })
}

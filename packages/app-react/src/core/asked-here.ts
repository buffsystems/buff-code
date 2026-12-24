// The chats this window has just asked something of (#1261). The server tells every window about
// a chat it opened; only the one where the person sent the request or answered the question goes
// to it. A window that merely shows or knows the same chat stays where it is.

import type { EventStream } from "./events"

const asked = new Set<string>()

/** The person sent a message or a command to this chat, or answered its question, in this window. */
export function markAskedHere(sessionID: string) {
  asked.add(sessionID)
}

export const askedHere = (sessionID: string) => asked.has(sessionID)

/** The turn is over — what the chat does later was not asked from here. */
export function followAskedHere(events: Pick<EventStream, "listen">) {
  return events.listen((event) => {
    if (
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
    )
      asked.delete(event.data.sessionID)
  })
}

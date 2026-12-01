// Recents (#1031): the sessions column lists the index read once plus the live sessions. A chat known
// only from the index (started before the window opened — on the phone, in the console) joins the live
// data on its first event, so its state mark follows its turns instead of freezing.

import type { EventStream } from "../../core/events"

type LiveData = {
  state: { get(): { session: { info: Record<string, unknown> } } }
  session: { sync(sessionID: string): Promise<unknown> }
}

export function followUnknown(events: EventStream, data: LiveData) {
  const asked = new Set<string>()
  return events.listen((event) => {
    if (!event.type.startsWith("session.") || event.type === "session.deleted") return
    const sessionID = (event.data as { sessionID?: unknown }).sessionID
    if (typeof sessionID !== "string" || asked.has(sessionID) || data.state.get().session.info[sessionID]) return
    asked.add(sessionID)
    void data.session.sync(sessionID).catch(() => asked.delete(sessionID))
  })
}

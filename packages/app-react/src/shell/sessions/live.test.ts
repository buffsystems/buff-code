import { expect, test } from "bun:test"
import { createEventSource } from "../../core/events"
import { event } from "../../core/data/fixtures"
import { followUnknown } from "./live"

// #1031: чат, известный окну только из индекса (начат до запуска окна, с телефона или из консоли),
// при первом своём событии становится живым — иначе его значок застывает на прочитанном индексе.
test("a chat known only from the index is read on its first event, once; a live one is left alone", () => {
  const synced: string[] = []
  const known = new Set(["ses_live"])
  const data = {
    state: { get: () => ({ session: { info: Object.fromEntries([...known].map((id) => [id, {}])) } }) },
    session: { sync: (id: string) => (synced.push(id), Promise.resolve()) },
  }
  const events = createEventSource()
  const stop = followUnknown(events.event, data)
  events.publish(event("session.execution.started", { sessionID: "ses_old" }))
  events.publish(event("session.execution.succeeded", { sessionID: "ses_old" }))
  events.publish(event("session.execution.started", { sessionID: "ses_live" }))
  expect(synced).toEqual(["ses_old"])
  stop()
  events.publish(event("session.execution.started", { sessionID: "ses_other" }))
  expect(synced).toEqual(["ses_old"])
})

import { expect, test } from "bun:test"
import { askedHere, followAskedHere, markAskedHere } from "./asked-here"
import { event } from "./data/fixtures"
import { createEventSource } from "./events"

test("#1261: a chat counts as asked from here until its turn is over", () => {
  const events = createEventSource()
  const stop = followAskedHere(events.event)
  expect(askedHere("ses_a")).toBe(false)
  markAskedHere("ses_a")
  markAskedHere("ses_b")
  events.publish(event("session.execution.started", { sessionID: "ses_a" }))
  expect(askedHere("ses_a")).toBe(true)
  events.publish(event("session.execution.succeeded", { sessionID: "ses_a" }))
  expect(askedHere("ses_a")).toBe(false)
  expect(askedHere("ses_b")).toBe(true)
  events.publish(event("session.execution.interrupted", { sessionID: "ses_b", reason: "user" }))
  expect(askedHere("ses_b")).toBe(false)
  stop()
})

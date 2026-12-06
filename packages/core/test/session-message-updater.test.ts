// How a turn ended is told by its idle marker (#1106): a turn interrupted because nothing happened for
// long says so, so clients do not take it for one the person stopped.
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionMessageUpdater } from "../src/session/message-updater"
import type { SessionMessage } from "../src/session/message"

const interrupted = (reason: "user" | "superseded" | "inactivity") => {
  const appended: SessionMessage.Info[] = []
  const none = () => Effect.succeed(undefined)
  const adapter = {
    getAgent: none,
    getModel: none,
    getLocation: none,
    getCurrentAssistant: none,
    getAssistant: none,
    getShell: none,
    getCompaction: none,
    updateAssistant: () => Effect.void,
    updateShell: () => Effect.void,
    updateCompaction: () => Effect.void,
    appendMessage: (message: SessionMessage.Info) => Effect.sync(() => void appended.push(message)),
  } as unknown as SessionMessageUpdater.Adapter
  const event = {
    id: "evt_1106",
    type: "session.execution.interrupted",
    created: Date.now(),
    data: { sessionID: "ses_1106", reason },
  } as unknown as Parameters<typeof SessionMessageUpdater.update>[1]
  Effect.runSync(SessionMessageUpdater.update(adapter, event))
  return appended
}

describe("the idle marker of an interrupted turn", () => {
  test("names why it was interrupted (#1106)", () => {
    expect(interrupted("inactivity")).toMatchObject([{ type: "idle", outcome: "interrupted", reason: "inactivity" }])
    expect(interrupted("user")).toMatchObject([{ type: "idle", outcome: "interrupted", reason: "user" }])
  })
})

import { expect, test } from "bun:test"
import { session } from "../../core/data/fixtures"
import { emptyData, type DataState } from "../../core/data/state"
import { workingChats } from "./status"

// #1231: only a chat whose answer is being written is dated by the present.
test("a chat at work counts, one that waits for a permission does not", () => {
  const empty = emptyData("/repo")
  const state = {
    ...empty,
    session: {
      ...empty.session,
      info: { ses_works: session("ses_works"), ses_waits: session("ses_waits"), ses_done: session("ses_done") },
      active: { ses_works: "running", ses_waits: "running", ses_done: "idle" },
      permission: { ses_waits: [{ id: "per_1", sessionID: "ses_waits" }] },
    },
  } as unknown as DataState
  expect(workingChats(state, false)).toEqual(["ses_works"])
})

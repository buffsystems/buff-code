import { expect, test } from "bun:test"
import type { Server } from "../../core/servers"
import type { ComposerDraft } from "./draft/draft"
import { createSessionRevert } from "./revert"

// #1159: «Вернуть как было» on the bar takes the whole rewind back, as on the web and the phone;
// redo (the /redo command) still steps forward one request at a time.
function rig() {
  const calls: string[] = []
  const messages = [
    { id: "u1", type: "user", text: "первый", parts: [], files: [], agents: [] },
    { id: "a1", type: "assistant" },
    { id: "u2", type: "user", text: "второй", parts: [], files: [], agents: [] },
  ]
  const state = { session: { message: { s: messages }, info: { s: { revert: { messageID: "u1" } } } } }
  const server = {
    data: {
      state: { get: () => state },
      session: { status: () => "idle", pending: { list: () => [] } },
    },
    api: () => ({
      session: {
        revert: {
          stage: async (input: { messageID: string }) => calls.push(`stage ${input.messageID}`),
          clear: async () => calls.push("clear"),
        },
        inbox: { list: async () => [] },
      },
    }),
  } as unknown as Server
  const draft = {
    current: () => [],
    contextItems: () => [],
    set: () => undefined,
    reset: () => calls.push("draft reset"),
    context: { replaceComments: () => undefined },
  } as unknown as ComposerDraft
  const revert = createSessionRevert({ server, sessionID: "s", directory: "/p", draft, notify: () => undefined })
  return { calls, revert }
}

test("bring back clears the whole rewind and empties the box", async () => {
  const { calls, revert } = rig()
  await revert.bringBack()
  expect(calls).toEqual(["clear", "draft reset"])
})

test("redo still moves the rewind forward one request", async () => {
  const { calls, revert } = rig()
  await revert.redo()
  expect(calls).toEqual(["stage u2"])
})

/** @jsxImportSource @opentui/solid */
// #1261: two consoles show one chat; the self-setup chat opens in the one where it was asked for.
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import type { Context } from "@opencode/plugin/tui/context"
import setup from "../../src/feature-plugins/buff/setup"
import { markAskedHere } from "../../src/util/asked-here"

async function opened(before: (publish: (type: string) => void) => void) {
  const went: string[] = []
  const listeners = new Map<string, (event: { data: { sessionID: string } }) => void>()
  const slots: ((input: { sessionID: string }) => JSX.Element)[] = []
  const context = {
    client: {
      rpc: () => ({
        events: {
          subscribe: async function* () {
            yield { data: { session: "ses_setup", from: "ses_here" } }
            yield { data: { session: "ses_else", from: "ses_other" } }
          },
        },
      }),
    },
    data: { on: (type: string, run: (event: { data: { sessionID: string } }) => void) => void listeners.set(type, run) },
    ui: {
      slot: (slot: { render: (input: { sessionID: string }) => JSX.Element }) => void slots.push(slot.render),
      tabs: { focus: () => false },
      router: { navigate: (to: { sessionID: string }) => void went.push(to.sessionID) },
      toast: { show: () => undefined },
    },
  } as unknown as Context
  await setup.setup(context)
  before((type) => listeners.get(type)?.({ data: { sessionID: "ses_here" } }))
  const app = await testRender(() => <>{slots[0]({ sessionID: "ses_here" })}</>)
  await Bun.sleep(0)
  app.renderer.destroy()
  return went
}

test("the console that only shows the chat stays where it is", async () => {
  expect(await opened(() => undefined)).toEqual([])
})

test("the console where the person asked goes to the self-setup chat", async () => {
  expect(await opened(() => markAskedHere("ses_here"))).toEqual(["ses_setup"])
})

test("a turn that is over leaves nothing asked", async () => {
  expect(
    await opened((publish) => {
      markAskedHere("ses_here")
      publish("session.execution.succeeded")
    }),
  ).toEqual([])
})

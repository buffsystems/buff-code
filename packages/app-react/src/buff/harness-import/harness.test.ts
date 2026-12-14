import { expect, test } from "bun:test"
import type { Server } from "../../core/servers"
import { createDialogStack } from "../../dialog/dialogs"
import { harnessOf } from "./harness"

// #1138 acceptance: Settings → Import is no project page, so «Найти, что перенести» scanned only the
// machine and the project's offer could not be brought back by hand in the window.

const fakeServer = (key: string) => {
  const scanned: { scope: string; directory?: string }[] = []
  const rpc = {
    scan: async (where: { scope: string; directory?: string }) => {
      scanned.push(where)
      return { scope: where.scope, groups: [], offer: false }
    },
    state: async () => ({ answer: "imported" }),
    chats: async () => null,
    events: { on: () => () => undefined },
  }
  const server = { key, api: () => ({ rpc: () => rpc }) } as unknown as Server
  return { server, scanned }
}

test("by hand, the project is the one whose chat was opened last", async () => {
  const { server, scanned } = fakeServer("by-hand-last")
  const harness = harnessOf(server, createDialogStack())
  await harness.project("/work/acme")
  await harness.project("/work/shop")
  scanned.length = 0
  await harness.find(undefined)
  expect(scanned).toEqual([{ scope: "machine" }, { scope: "project", directory: "/work/shop" }])
})

test("by hand from a project's own settings, that project", async () => {
  const { server, scanned } = fakeServer("by-hand-given")
  const harness = harnessOf(server, createDialogStack())
  await harness.project("/work/acme")
  scanned.length = 0
  await harness.find("/work/pos")
  expect(scanned).toEqual([{ scope: "machine" }, { scope: "project", directory: "/work/pos" }])
})

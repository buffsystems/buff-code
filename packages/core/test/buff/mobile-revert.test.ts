// Откат и ответвление с телефона и из веба (#1159): то же, что в окне — предпросмотр отката,
// откат только переписки, сколько файлов вернулось.
import { describe, expect, test } from "bun:test"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

const record: DeviceRecord = {
  peer: "m",
  device: "web",
  dh: "x",
  display: "Firefox",
  pairId: "P1",
  created: 1,
  login: "owner",
  org: null,
}

function machine() {
  const sent: Array<{ method: string; path: string; body?: any; query?: any }> = []
  const call: Call = async (method, route, options) => {
    sent.push({ method, path: route, body: options?.body, query: (options as any)?.query })
    if (route === "/api/session/s1")
      return { data: { id: "s1", location: { directory: "/work/shop" }, revert: { messageID: "m2", files: [{}, {}] } } }
    if (route === "/api/rpc/buff.turn/preview") return { output: { snapshots: false, files: [] } }
    if (route.startsWith("/api/rpc/")) return { output: {} }
    return method === "GET" ? { data: [] } : { data: {} }
  }
  return { sent, api: mobileApi(call) }
}

describe("rewind from the phone and the web (#1159)", () => {
  test("the rewind's preview is asked of the machine, in the chat's folder", async () => {
    const { api, sent } = machine()
    const got = await api.run(record, "rpc", {
      session: "s1",
      id: "buff.turn",
      method: "preview",
      input: { sessionID: "s1", messageID: "m2" },
    })
    expect(got).toMatchObject({ output: { snapshots: false, files: [] } })
    expect(sent.at(-1)).toMatchObject({ method: "POST", path: "/api/rpc/buff.turn/preview" })
  })

  test("a rewind brings the files back unless only the conversation is asked", async () => {
    const { api, sent } = machine()
    await api.run(record, "session.undo", { session: "s1", message: "m2" })
    expect(sent.at(-1)).toMatchObject({ path: "/api/session/s1/revert/stage", body: { messageID: "m2", files: true } })
    await api.run(record, "session.undo", { session: "s1", message: "m2", files: false })
    expect(sent.at(-1)).toMatchObject({ path: "/api/session/s1/revert/stage", body: { messageID: "m2", files: false } })
  })
})

test("a rewound chat says how many files came back, for the «Bring it back» bar", async () => {
  const { api } = machine()
  const got = (await api.run(record, "session.state", { session: "s1" })) as Record<string, unknown>
  expect(got).toMatchObject({ reverted: "m2", revertedFiles: 2 })
})

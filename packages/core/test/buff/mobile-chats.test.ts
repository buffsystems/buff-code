// Web client (#969): what a person does with a chat from the list — remove, move, pin, archive,
// branch, export — and the search over what was said. The fake `Call` stands for the server.
import { describe, expect, test } from "bun:test"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

const record: DeviceRecord = {
  peer: "m",
  device: "web",
  dh: "x",
  display: "Browser",
  pairId: "P1",
  created: 1,
  login: "owner",
  org: null,
}
const HOME = "/home/user"
const SHOP = `${HOME}/projects/shop`
const machine = { home: HOME, cloud: true, limits: { uploadMaxBytes: 1000, memoryMaxChars: 500, mcpServersMax: 3, importMaxBytes: 1000 } }

function server(active: string[] = []) {
  const calls: Array<{ method: string; path: string; query?: Record<string, unknown>; body?: unknown }> = []
  const call: Call = async (method, route, options) => {
    calls.push({ method, path: route, query: options?.query, body: options?.body })
    if (route === "/api/location") return { directory: HOME, project: { id: "home", directory: HOME, canonical: HOME } }
    if (route === "/api/project")
      return [
        { id: "home", canonical: HOME, time: { updated: 2 } },
        { id: "p1", canonical: SHOP, name: "Shop", time: { updated: 3 } },
      ]
    if (route === "/api/session/active") return { data: Object.fromEntries(active.map((id) => [id, {}])) }
    if (route === "/api/session/s1") return { data: { id: "s1", title: "Menu", projectID: "p1", location: { directory: SHOP } } }
    if (route === "/api/session/s1/fork") return { data: { id: "s9", title: "Menu" } }
    if (route === "/api/rpc/buff.export/file") {
      const { input } = options?.body as { input: { format: string } }
      const text = input.format === "md" ? "# Menu\n" : "%PDF-"
      return { output: { name: `Menu.${input.format}`, mime: "text/x", data: Buffer.from(text).toString("base64") } }
    }
    if (route === "/api/rpc/buff.search/page")
      return {
        output: {
          next: "6|s2",
          results: [
          {
            sessionID: "s1",
            title: "Menu",
            directory: SHOP,
            messageID: "m1",
            role: "user",
            time: 6,
            fragment: { before: "", match: "hello", after: "" },
            more: 2,
          },
          {
            sessionID: "s2",
            directory: HOME,
            messageID: "m2",
            role: "assistant",
            time: 5,
            fragment: { before: "say ", match: "hello", after: "" },
            more: 0,
          },
          ],
        },
      }
    if (route === "/api/rpc/buff.session-marks/get")
      return { output: { pinned: [], archived: [], groups: [], membership: {}, icons: { s1: { type: "emoji", emoji: "🔥" } } } }
    return { data: {} }
  }
  return { calls, call }
}
const last = (calls: ReturnType<typeof server>["calls"], route: string) => calls.findLast((c) => c.path === route)

describe("chat operations", () => {
  test("remove deletes the chat on the machine", async () => {
    const { calls, call } = server()
    expect(await mobileApi(call, undefined, { machine }).run(record, "session.remove", { session: "s1" })).toEqual({ ok: true })
    expect(last(calls, "/api/session/s1")?.method).toBe("DELETE")
  })

  test("move goes to the project's folder, or home when the project is null (one's own computer, #1049)", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine: { ...machine, cloud: false } })
    await api.run(record, "session.move", { session: "s1", project: "p1" })
    expect(last(calls, "/api/session/s1/move")?.body).toEqual({ directory: SHOP })
    await api.run(record, "session.move", { session: "s1", project: null })
    expect(last(calls, "/api/session/s1/move")?.body).toEqual({ directory: HOME })
    await expect(api.run(record, "session.move", { session: "s1", project: "nope", lang: "en" })).rejects.toThrow(
      "No such project on this machine",
    )
    await expect(api.run(record, "session.move", { session: "s1", lang: "en" })).rejects.toThrow("The field project is required")
  })

  test("a running chat is not moved", async () => {
    const { calls, call } = server(["s1"])
    await expect(
      mobileApi(call, undefined, { machine }).run(record, "session.move", { session: "s1", project: null, lang: "en" }),
    ).rejects.toThrow("The chat is working — wait for it to finish or stop it")
    expect(last(calls, "/api/session/s1/move")).toBeUndefined()
  })

  test("pin and archive are the person's marks, the same the window keeps", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    await api.run(record, "session.pin", { session: "s1", on: true })
    expect(last(calls, "/api/rpc/buff.session-marks/change")).toMatchObject({
      query: { "location[directory]": HOME },
      body: { input: { type: "pin", sessionID: "s1", on: true } },
    })
    await api.run(record, "session.archive", { session: "s1", on: false })
    expect(last(calls, "/api/rpc/buff.session-marks/change")?.body).toEqual({
      input: { type: "archive", sessionID: "s1", on: false },
    })
  })

  test("a chat's own icon is a mark too; without one the stock icon is back (#1241)", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    const icon = { type: "lucide", name: "Bug", color: "red" }
    await api.run(record, "session.icon", { session: "s1", icon })
    expect(last(calls, "/api/rpc/buff.session-marks/change")?.body).toEqual({
      input: { type: "icon", sessionID: "s1", icon },
    })
    await api.run(record, "session.icon", { session: "s1", icon: null })
    expect(last(calls, "/api/rpc/buff.session-marks/change")?.body).toEqual({ input: { type: "icon", sessionID: "s1" } })
  })

  test("the icons picked lately come from the marks (#1263)", async () => {
    const { call } = server()
    expect(await mobileApi(call, undefined, { machine }).run(record, "icons.recent", {})).toEqual({
      ok: true,
      icons: [{ type: "emoji", emoji: "🔥" }],
    })
  })

  test("a branch copies the history before a message and is titled after its chat, in the person's language", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    expect(await api.run(record, "session.fork", { session: "s1", before: "m3", lang: "ru" })).toEqual({
      ok: true,
      session: { id: "s9" },
    })
    expect(last(calls, "/api/session/s1/fork")?.body).toEqual({ before: "m3" })
    expect(last(calls, "/api/session/s9")).toMatchObject({ method: "PATCH", body: { title: "Ветка: Menu" } })
    await api.run(record, "session.fork", { session: "s1", lang: "en" })
    expect(last(calls, "/api/session/s1/fork")?.body).toEqual({})
    expect(last(calls, "/api/session/s9")?.body).toEqual({ title: "Branch: Menu" })
  })

  test("export: the machine's service makes the file from the whole chat — Markdown as text, PDF as bytes", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    expect(await api.run(record, "session.export", { session: "s1", format: "md", lang: "en" })).toEqual({
      ok: true,
      name: "Menu.md",
      mime: "text/x",
      text: "# Menu\n",
    })
    expect(last(calls, "/api/rpc/buff.export/file")?.body).toEqual({
      input: { session: "s1", format: "md", work: false, lang: "en" },
    })
    expect(await api.run(record, "session.export", { session: "s1", format: "pdf", work: true })).toEqual({
      ok: true,
      name: "Menu.pdf",
      mime: "text/x",
      data: Buffer.from("%PDF-").toString("base64"),
    })
    expect(last(calls, "/api/rpc/buff.export/file")?.body).toEqual({ input: { session: "s1", format: "pdf", work: true } })
    await expect(api.run(record, "session.export", { session: "s1", format: "docx", lang: "en" })).rejects.toThrow(
      "The format is md, json or pdf",
    )
  })
})

describe("an undone turn", () => {
  test("the chat's state names the message the chat is taken back to — what follows it goes with the next request", async () => {
    const { call } = server()
    const staged: Call = async (method, route, options) =>
      route === "/api/session/s1" && method === "GET"
        ? { data: { id: "s1", title: "Menu", projectID: "p1", location: { directory: SHOP }, revert: { messageID: "m4" } } }
        : route === "/api/session/s1/message" || route === "/api/session"
          ? { data: [] }
          : call(method, route, options)
    const state = (await mobileApi(staged, undefined, { machine }).run(record, "session.state", { session: "s1" })) as any
    expect(state.reverted).toBe("m4")
    const unstaged: Call = async (method, route, options) =>
      route === "/api/session" ? { data: [] } : call(method, route, options)
    const plain = (await mobileApi(unstaged, undefined, { machine }).run(record, "session.state", { session: "s1" })) as any
    expect("reverted" in plain).toBe(false)
  })

  test("a part still being written is shown with what is written so far", async () => {
    const { call } = server()
    const writing: Call = async (method, route, options) =>
      route === "/api/session/s1/message"
        ? { data: [{ id: "m1", type: "assistant", content: [{ type: "text", text: "" }] }] }
        : route === "/api/session"
          ? { data: [] }
          : call(method, route, options)
    const api = mobileApi(writing, undefined, {
      machine,
      writing: (messages) => messages.map((m: any) => ({ ...m, content: [{ type: "text", text: "Прив", streaming: true }] })),
    })
    const state = (await api.run(record, "session.state", { session: "s1" })) as any
    expect(state.messages[0].content).toEqual([{ type: "text", text: "Прив", streaming: true }])
  })
})

describe("search", () => {
  test("matches name their chat and its project — null outside projects", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    expect(await api.run(record, "search", { query: "hello" })).toEqual({
      ok: true,
      next: "6|s2",
      results: [
        {
          session: "s1",
          title: "Menu",
          project: "p1",
          message: "m1",
          role: "user",
          time: 6,
          fragment: { before: "", match: "hello", after: "" },
          more: 2,
        },
        {
          session: "s2",
          title: "",
          project: null,
          message: "m2",
          role: "assistant",
          time: 5,
          fragment: { before: "say ", match: "hello", after: "" },
          more: 0,
        },
      ],
    })
    // #1032: a page of the default size; where it ended is handed on.
    expect(last(calls, "/api/rpc/buff.search/page")?.body).toEqual({ input: { query: "hello", limit: 20 } })
    expect((await api.run(record, "search", { query: "hello" })).next).toBe("6|s2")
  })

  test("a page is asked by `limit` and `after`, never over the machine's cap", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    await api.run(record, "search", { query: "hello", limit: 500, after: "9|s0" })
    expect(last(calls, "/api/rpc/buff.search/page")?.body).toEqual({
      input: { query: "hello", limit: 50, after: "9|s0" },
    })
    const capped = { ...machine, limits: { ...machine.limits, searchPageMax: 5 } }
    await mobileApi(call, undefined, { machine: capped }).run(record, "search", { query: "hello", limit: 30 })
    expect(last(calls, "/api/rpc/buff.search/page")?.body).toEqual({ input: { query: "hello", limit: 5 } })
  })

  test("a query too short to search is answered with nothing, without asking the machine", async () => {
    const { calls, call } = server()
    expect(await mobileApi(call, undefined, { machine }).run(record, "search", { query: " a " })).toEqual({
      ok: true,
      results: [],
      next: null,
    })
    expect(last(calls, "/api/rpc/buff.search/page")).toBeUndefined()
  })
})

// autonomous-dev/cloud-front#1198: a chat that follows a Claude Code dialog, from the phone and the
// web — it says so in its state, shows Claude Code's work as its own, and takes nothing that
// would write into the dialog: that is refused by the machine, not only hidden by the client.
import { describe, expect, test } from "bun:test"
import { RefusalError, type DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

const record: DeviceRecord = {
  peer: "m",
  device: "phone",
  dh: "x",
  display: "Pixel",
  pairId: "P1",
  created: 1,
  login: "owner",
  org: null,
}

function machine(follows: Record<string, { busy: boolean; waiting?: true }>) {
  const sent: Array<{ method: string; path: string }> = []
  const call: Call = async (method, route) => {
    sent.push({ method, path: route })
    if (route === "/api/location") return { project: { id: "home" } }
    if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
    if (route === "/api/session/active") return { data: {} }
    if (route === "/api/session" && method === "GET")
      return {
        data: [
          { id: "ses_claude", title: "From Claude Code", projectID: "p1", time: { created: 1, updated: 2 } },
          { id: "ses_own", title: "Own", projectID: "p1", time: { created: 1, updated: 2 } },
        ],
      }
    const one = /^\/api\/session\/(ses_\w+)$/.exec(route)
    if (one && method === "GET")
      return { data: { id: one[1], title: "T", projectID: "p1", location: { directory: "/work/shop" }, time: { created: 1, updated: 2 } } }
    if (route.endsWith("/message")) return { data: [] }
    if (route.endsWith("/fork")) return { data: { id: "ses_branch", title: "T" } }
    return { data: [] }
  }
  const api = mobileApi(call, undefined, {
    claudeChats: {
      follows: async (session) => follows[session],
      working: async () =>
        new Map(
          Object.entries(follows).flatMap(([id, chat]) =>
            chat.busy ? [[id, chat.waiting ? ("waiting" as const) : ("busy" as const)] as const] : [],
          ),
        ),
    },
  })
  return { sent, api }
}

describe("a chat that follows a Claude Code dialog (#1198)", () => {
  test("its state says so, and Claude Code at work is the chat at work", async () => {
    const { api } = machine({ ses_claude: { busy: true } })
    expect(await api.state("ses_claude")).toMatchObject({ follows: "claude-code", running: true })
    const own = await api.state("ses_own")
    expect(own.running).toBe(false)
    expect("follows" in own).toBe(false)
  })

  test("Claude Code waiting: the chat is not at work, and still followed", async () => {
    const { api } = machine({ ses_claude: { busy: false } })
    expect(await api.state("ses_claude")).toMatchObject({ follows: "claude-code", running: false })
  })

  test("the lists mark the chat Claude Code works in as working", async () => {
    const { api } = machine({ ses_claude: { busy: true } })
    const listed = (await api.run(record, "sessions.list", { project: "p1" })) as unknown as {
      sessions: { id: string; running: boolean }[]
    }
    expect(listed.sessions.map((s) => [s.id, s.running])).toEqual([
      ["ses_claude", true],
      ["ses_own", false],
    ])
    const chats = (await api.run(record, "chats.list", {})) as unknown as { chats: { id: string; running: boolean }[] }
    expect(chats.chats.map((s) => [s.id, s.running])).toEqual([
      ["ses_claude", true],
      ["ses_own", false],
    ])
    expect(await api.chat("ses_claude", false)).toMatchObject({ type: "chat", chat: { id: "ses_claude", running: true } })
  })

  test("the dialog waits for the person in Claude Code: the chat and every list say so (#1232)", async () => {
    const { api } = machine({ ses_claude: { busy: true, waiting: true } })
    expect(await api.state("ses_claude")).toMatchObject({ follows: "claude-code", running: true, waiting: true })
    expect("waiting" in (await api.state("ses_own"))).toBe(false)
    const waits = (rows: { id: string; waiting?: boolean }[]) => rows.map((s) => [s.id, s.waiting ?? false])
    const listed = (await api.run(record, "sessions.list", { project: "p1" })) as any
    const chats = (await api.run(record, "chats.list", {})) as any
    for (const rows of [listed.sessions, chats.chats])
      expect(waits(rows)).toEqual([
        ["ses_claude", true],
        ["ses_own", false],
      ])
    expect(await api.chat("ses_claude", false)).toMatchObject({ chat: { running: true, waiting: true } })
  })

  const writing: Array<[string, Record<string, unknown>]> = [
    ["session.prompt", { text: "hi" }],
    ["session.queue.send", { item: "q1" }],
    ["session.retry", { message: "m1" }],
    ["session.undo", { message: "m1" }],
    ["session.redo", {}],
    ["session.compact", {}],
    ["commands.run", { name: "init" }],
  ]
  for (const [op, args] of writing)
    test(`${op} is refused, in the phone's language, and reaches nothing`, async () => {
      const { api, sent } = machine({ ses_claude: { busy: false } })
      const refused = (lang: string) => api.run(record, op, { ...args, session: "ses_claude", lang }).then(
        () => undefined,
        (err: unknown) => err,
      )
      const en = await refused("en")
      expect(en).toBeInstanceOf(RefusalError)
      expect((en as Error).message).toBe(
        "This chat was started in Claude Code and continues only there. To continue here, make a branch or start a new chat.",
      )
      expect(((await refused("ru")) as Error).message).toBe(
        "Чат начат в Claude Code, продолжить его можно только там. Чтобы продолжить здесь, сделайте ветку или начните новый чат.",
      )
      expect(sent.some((x) => x.method !== "GET")).toBe(false)
    })

  test("a branch is made, and the chat is renamed, as of any chat", async () => {
    const { api } = machine({ ses_claude: { busy: false } })
    expect(await api.run(record, "session.fork", { session: "ses_claude" })).toMatchObject({
      ok: true,
      session: { id: "ses_branch" },
    })
    expect(await api.run(record, "session.rename", { session: "ses_claude", title: "x" })).toMatchObject({ ok: true })
  })

  test("a chat of Buff Code is written into as before", async () => {
    const { api, sent } = machine({ ses_claude: { busy: false } })
    await api.run(record, "session.prompt", { session: "ses_own", text: "hi" })
    expect(sent.some((x) => x.method === "POST" && x.path === "/api/session/ses_own/prompt")).toBe(true)
  })
})

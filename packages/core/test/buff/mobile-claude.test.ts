// #1174: Claude Code on the phone — its state and plan limits in the machine's words and the
// phone's language, and its sessions running outside Buff Code: continue one as a chat, stop one.
import { describe, expect, test } from "bun:test"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

const record: DeviceRecord = {
  peer: "m",
  device: "phone",
  dh: "x",
  display: "Phone",
  pairId: "P1",
  created: 1,
  login: "owner",
  org: null,
}
const HOME = "/home/user"
const machine = {
  home: HOME,
  cloud: false,
  limits: { uploadMaxBytes: 1000, memoryMaxChars: 40, mcpServersMax: 3, importMaxBytes: 1000 },
}

function server(over: Record<string, unknown> = {}) {
  const asked: Array<{ route: string; directory?: unknown; input?: unknown }> = []
  const call: Call = async (method, route, o) => {
    const input = (o?.body as { input?: unknown } | undefined)?.input
    if (route.startsWith("/api/rpc/")) asked.push({ route, directory: o?.query?.["location[directory]"], input })
    if (route in over) return over[route]
    if (route === "/api/location") return { directory: HOME, project: { id: "home", directory: HOME, canonical: HOME } }
    if (route === "/api/project") return [{ id: "shop", worktree: `${HOME}/shop`, name: "Shop", time: { updated: 1 } }]
    if (route === "/api/rpc/buff.claude-code/status")
      return {
        output: {
          state: "signed-in",
          version: "2.1.0",
          method: "claude.ai",
          plan: "max",
          windows: [{ id: "week", usedPct: 95, resetAt: null }],
          apiKey: false,
        },
      }
    if (route === "/api/rpc/buff.claude-code/running")
      return {
        output: {
          sessions: [
            { pid: 7, session: "abc", directory: "/home/user/shop", busy: true, started: 5 },
            { pid: 8, session: "def", directory: "/srv/site", name: "Site fixes", busy: false },
          ],
        },
      }
    if (route === "/api/rpc/buff.claude-code/continue") return { output: { sessionID: "ses_1" } }
    if (route === "/api/rpc/buff.claude-code/stop") return { output: { stopped: true } }
    if (method === "GET" && route === "/api/session/ses_1") return { data: { id: "ses_1", projectID: "shop" } }
    return { data: [] }
  }
  return { api: mobileApi(call, undefined, { machine }), asked }
}

describe("Claude Code on the phone", () => {
  test("the state and the limits come worded, in the phone's language", async () => {
    const { api, asked } = server()
    expect(await api.run(record, "claude.status", { lang: "ru" })).toMatchObject({
      state: "signed-in",
      line: "Вход выполнен · план max",
      version: "версия 2.1.0",
      windows: [{ id: "week", label: "Лимит на неделю", usedPct: 95, used: "израсходовано 95 %", tone: "low" }],
      chat: { text: "Claude Code — Лимит на неделю: израсходовано 95 %" },
    })
    expect(asked.at(-1)).toEqual({ route: "/api/rpc/buff.claude-code/status", directory: HOME, input: {} })
    expect(await api.run(record, "claude.status", { lang: "en", refresh: true })).toMatchObject({
      line: "Signed in · plan max",
    })
    expect(asked.at(-1)?.input).toEqual({ refresh: true })
  })

  test("the sessions running outside Buff Code are named: by their name or their folder", async () => {
    const { api } = server()
    expect(await api.run(record, "claude.running", {})).toMatchObject({
      sessions: [
        { pid: 7, session: "abc", name: "shop", directory: "/home/user/shop", busy: true, started: 5 },
        { pid: 8, session: "def", name: "Site fixes", directory: "/srv/site", busy: false },
      ],
    })
  })

  test("a continued session says where the phone opens its chat", async () => {
    const { api } = server()
    expect(await api.run(record, "claude.continue", { session: "abc" })).toMatchObject({
      session: "ses_1",
      project: "shop",
    })
    const outside = server({ "/api/session/ses_1": { data: { id: "ses_1", projectID: "elsewhere" } } })
    expect(await outside.api.run(record, "claude.continue", { session: "abc" })).toMatchObject({
      session: "ses_1",
      project: "home",
    })
    const none = server({ "/api/rpc/buff.claude-code/continue": { output: {} } })
    await expect(none.api.run(record, "claude.continue", { session: "abc", lang: "ru" })).rejects.toThrow(
      "Сессию не удалось перенести.",
    )
  })

  test("a session is stopped by its process; one that did not stop is said so", async () => {
    const { api, asked } = server()
    expect(await api.run(record, "claude.stop", { pid: 7 })).toMatchObject({ stopped: true })
    expect(asked.at(-1)?.input).toEqual({ pid: 7 })
    const stuck = server({ "/api/rpc/buff.claude-code/stop": { output: { stopped: false } } })
    await expect(stuck.api.run(record, "claude.stop", { pid: 7, lang: "ru" })).rejects.toThrow(
      "Сессию не удалось остановить.",
    )
  })
})

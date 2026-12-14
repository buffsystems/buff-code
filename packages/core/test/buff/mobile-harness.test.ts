// Phone (#1138): the harness.* commands are the engine's buff.harnessImport — the machine's offer in
// the machine's home, a project's offer in the project's folder.
import { describe, expect, test } from "bun:test"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { harnessOps } from "../../src/buff/mobile/api-harness"
import { HARNESS_STREAM, harnessRecord } from "../../src/buff/mobile/harness-push"
import type { Kit } from "../../src/buff/mobile/api-kit"

const record = {} as DeviceRecord
const HOME = "/home/user"

function rig() {
  const calls: { route: string; directory: unknown; input: unknown }[] = []
  const kit = {
    home: async () => ({ project: "home", directory: HOME }),
    project: async (id: string) => {
      if (id !== "p1") throw new Error("no such project")
      return { id: "p1", canonical: "/home/user/shop-api", time: { updated: 0 } }
    },
    call: async (_method: string, route: string, o?: { query?: Record<string, unknown>; body?: unknown }) => {
      calls.push({
        route: route.replace("/api/rpc/buff.harnessImport/", ""),
        directory: o?.query?.["location[directory]"],
        input: (o?.body as { input?: unknown })?.input,
      })
      if (route.endsWith("/scan")) return { output: { scope: "machine", groups: [], offer: false } }
      if (route.endsWith("/apply")) return { output: { scope: "project", groups: [] } }
      if (route.endsWith("/state")) return { output: { answer: "declined" } }
      if (route.endsWith("/chats")) return { output: null }
      return { output: {} }
    },
  } as unknown as Kit
  const ops = harnessOps(kit)
  const run = (op: string, args: Record<string, unknown> = {}) =>
    ops[op]!(args, record) as Promise<Record<string, unknown>>
  return { run, calls }
}

describe("harness commands of the phone (#1138)", () => {
  test("machine — in the home, project — in its folder; picked keys go as they are", async () => {
    const r = rig()
    expect(await r.run("harness.scan", { scope: "machine" })).toEqual({
      offer: { scope: "machine", groups: [], offer: false },
    })
    expect(await r.run("harness.apply", { scope: "project", project: "p1", picked: ["mcp/claude:a", 3] })).toEqual({
      result: { scope: "project", groups: [] },
    })
    await r.run("harness.decline", { scope: "project", project: "p1" })
    expect(await r.run("harness.state", { scope: "machine" })).toEqual({ answer: "declined" })
    expect(await r.run("harness.chats")).toEqual({ chats: null })
    expect(r.calls).toEqual([
      { route: "scan", directory: HOME, input: { scope: "machine", directory: HOME } },
      {
        route: "apply",
        directory: "/home/user/shop-api",
        input: { scope: "project", directory: "/home/user/shop-api", picked: ["mcp/claude:a"] },
      },
      {
        route: "decline",
        directory: "/home/user/shop-api",
        input: { scope: "project", directory: "/home/user/shop-api" },
      },
      { route: "state", directory: HOME, input: { scope: "machine", directory: HOME } },
      { route: "chats", directory: HOME, input: undefined },
    ])
  })

  test("without a scope, or a project without its id, the machine is not asked", async () => {
    const r = rig()
    await expect(r.run("harness.scan", {})).rejects.toThrow(/scope/)
    await expect(r.run("harness.scan", { scope: "project" })).rejects.toThrow(/project/)
    expect(r.calls).toEqual([])
  })
})

describe("pushed to the phone (#1138)", () => {
  test("the chats' progress and an answer go out with the record itself", () => {
    const job = { id: "j1", state: "running" as const, total: 3, done: 1, moved: 1, already: 0, skipped: [], started: 5 }
    expect(HARNESS_STREAM).toBe("bc.harness")
    expect(harnessRecord({ type: "chats", job })).toEqual({ type: "chats", job })
    expect(harnessRecord({ type: "answered", scope: "project", projectID: "p1", answer: "declined" })).toEqual({
      type: "answered",
      scope: "project",
      projectID: "p1",
      answer: "declined",
    })
    expect(harnessRecord({ type: "answered", scope: "machine", answer: "imported" })).toEqual({
      type: "answered",
      scope: "machine",
      answer: "imported",
    })
  })
})

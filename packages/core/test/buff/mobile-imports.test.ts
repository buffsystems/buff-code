// Phone and web (#973): the imports.* commands are the engine's buff.chatImport in the machine's
// home — the parts of an archive, the start, the list, the memory prompt and its answer.
import { describe, expect, test } from "bun:test"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { importOps } from "../../src/buff/mobile/api-imports"
import type { Kit } from "../../src/buff/mobile/api-kit"

const record = {} as DeviceRecord
const HOME = "/home/user"

function rig() {
  const calls: { route: string; directory: unknown; input: Record<string, unknown> }[] = []
  const kit = {
    home: async () => ({ project: "home", directory: HOME }),
    call: async (_method: string, route: string, o?: { query?: Record<string, unknown>; body?: unknown }) => {
      const input = ((o?.body as { input?: Record<string, unknown> })?.input ?? {}) as Record<string, unknown>
      calls.push({
        route: route.replace("/api/rpc/buff.chatImport/", ""),
        directory: o?.query?.["location[directory]"],
        input,
      })
      if (route.endsWith("/start")) return { output: { id: "imp1", state: "running" } }
      if (route.endsWith("/list")) return { output: [{ id: "imp1" }] }
      if (route.endsWith("/memoryPrompt")) return { output: { text: "промпт" } }
      if (route.endsWith("/memoryAdd")) return { output: { added: 1 } }
      return { output: {} }
    },
  } as unknown as Kit
  const ops = importOps(kit)
  const run = (op: string, args: Record<string, unknown> = {}) => ops[op]!(args, record) as Promise<Record<string, any>>
  return { run, calls }
}

describe("import commands of the phone and the web", () => {
  test("every command is buff.chatImport in the machine's home", async () => {
    const r = rig()
    await r.run("imports.upload", { id: "u1", seq: 0, of: 1, name: "export.zip", data: "aGk=" })
    expect(await r.run("imports.start", { upload_id: "u1" })).toEqual({ import: { id: "imp1", state: "running" } })
    expect(await r.run("imports.list")).toEqual({ imports: [{ id: "imp1" }] })
    await r.run("imports.get", { id: "imp1" })
    await r.run("imports.remove", { id: "imp1" })
    expect(await r.run("imports.memoryPrompt")).toEqual({ text: "промпт" })
    expect(await r.run("imports.memoryAdd", { text: "- Живёт в Казани" })).toEqual({ added: 1 })
    expect(r.calls.map((c) => c.route)).toEqual([
      "upload",
      "start",
      "list",
      "get",
      "remove",
      "memoryPrompt",
      "memoryAdd",
    ])
    expect(r.calls.every((c) => c.directory === HOME)).toBe(true)
    expect(r.calls[0]!.input).toEqual({ id: "u1", seq: 0, of: 1, name: "export.zip", data: "aGk=" })
    expect(r.calls[1]!.input).toEqual({ upload: "u1" })
  })

  test("a start without an upload id is refused before the machine is asked", async () => {
    const r = rig()
    await expect(r.run("imports.start", {})).rejects.toThrow(/upload_id/)
    expect(r.calls).toEqual([])
  })
})

describe("an imported chat in the lists", () => {
  test("carries the name of the service it came from; any other chat does not", async () => {
    const { importedOf } = await import("../../src/buff/mobile/api-machine")
    expect(importedOf({ buffImport: { source: "chatgpt", import: "i1", key: "c1" } })).toEqual({ imported: "ChatGPT" })
    expect(importedOf({ origin: "phone" })).toEqual({})
    // #1100: a run of an automation says which, so the clients fold the runs into one row.
    const { runOf } = await import("../../src/buff/mobile/api-machine")
    expect(runOf({ buffAutomation: { id: "a1", run: "r1", title: "Почта" } })).toEqual({
      run: { automation: "a1", title: "Почта" },
    })
    expect(runOf({ origin: "phone" })).toEqual({})
    expect(importedOf(undefined)).toEqual({})
  })
})

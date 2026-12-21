// autonomous-dev/cloud-front#1198: a Claude Code dialog read while Claude Code still works on it —
// the turn is left open and a call without a result is a running one, not a failed one.
import { afterAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { HarnessChatsClaudeCode } from "../../../src/buff/harness-import/chats/index"

const options = { home: "/home/dev", untitled: "Chat from Claude Code" }
const dir = await mkdtemp(path.join(os.tmpdir(), "claude-live-"))
afterAll(() => rm(dir, { recursive: true, force: true }))

const line = (value: object) => JSON.stringify(value)
const said = (uuid: string, parent: string | null, text: string, at: string) =>
  line({ type: "user", uuid, parentUuid: parent, timestamp: at, cwd: "/home/dev", message: { role: "user", content: text } })
const answered = (uuid: string, parent: string, id: string, content: object[], at: string) =>
  line({
    type: "assistant",
    uuid,
    parentUuid: parent,
    timestamp: at,
    message: { id, role: "assistant", model: "claude-test", content },
  })
const write = async (name: string, lines: string[]) => {
  const file = path.join(dir, `${name}.jsonl`)
  await writeFile(file, lines.join("\n") + "\n")
  return file
}

describe("диалог Claude Code, который ещё идёт (#1198)", () => {
  test("ход не закрыт отметкой; вызов без результата — идущий", async () => {
    const file = await write("going", [
      said("u1", null, "run the tests", "2026-12-21T10:00:00Z"),
      answered("a1", "u1", "m1", [{ type: "text", text: "Running." }], "2026-12-21T10:00:01Z"),
      answered("a2", "a1", "m1", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test" } }], "2026-12-21T10:00:02Z"),
    ])
    const live = await HarnessChatsClaudeCode.convert(file, { ...options, live: true })
    expect(live.data.messages.map((m) => m.type)).toEqual(["user", "assistant"])
    const tool = live.data.messages[1]!
    expect(tool.type === "assistant" && tool.content.find((part) => part.type === "tool")).toMatchObject({
      state: { status: "running", input: { command: "bun test" } },
    })
    // Тот же файл, когда Claude Code уже не работает: ход закрыт, вызов остался без результата.
    const stopped = await HarnessChatsClaudeCode.convert(file, options)
    expect(stopped.data.messages.map((m) => m.type)).toEqual(["user", "assistant", "idle"])
    const failed = stopped.data.messages[1]!
    expect(failed.type === "assistant" && failed.content.find((part) => part.type === "tool")).toMatchObject({
      state: { status: "error" },
    })
  })

  test("идущим считается только вызов последнего ответа: прежний, оставшийся без результата, — ошибка", async () => {
    const file = await write("earlier", [
      said("u1", null, "one", "2026-12-21T10:00:00Z"),
      answered("a1", "u1", "m1", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "a" } }], "2026-12-21T10:00:01Z"),
      said("u2", "a1", "two", "2026-12-21T10:01:00Z"),
      answered("a2", "u2", "m2", [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "b" } }], "2026-12-21T10:01:01Z"),
    ])
    const live = await HarnessChatsClaudeCode.convert(file, { ...options, live: true })
    const states = live.data.messages.flatMap((m) =>
      m.type === "assistant" ? m.content.flatMap((part) => (part.type === "tool" ? [part.state.status] : [])) : [],
    )
    expect(states).toEqual(["error", "running"])
    expect(live.data.messages.map((m) => m.type)).toEqual(["user", "assistant", "idle", "user", "assistant"])
  })

  test("человек только что написал, ответа ещё нет — ход открыт", async () => {
    const file = await write("asked", [
      said("u1", null, "one", "2026-12-21T10:00:00Z"),
      answered("a1", "u1", "m1", [{ type: "text", text: "Done." }], "2026-12-21T10:00:01Z"),
      said("u2", "a1", "two", "2026-12-21T10:01:00Z"),
    ])
    const live = await HarnessChatsClaudeCode.convert(file, { ...options, live: true })
    expect(live.data.messages.map((m) => m.type)).toEqual(["user", "assistant", "idle", "user"])
  })
})

import { describe, expect, test } from "bun:test"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { helperWork, toolCalls } from "./work-count"

const tool = (name: string, metadata: Record<string, unknown> = {}) =>
  ({
    id: `${name}-${Math.random()}`,
    type: "tool",
    name,
    state: { status: "completed", input: {}, content: [], structured: {}, metadata },
  }) as unknown as SessionMessageAssistantTool

const assistant = (id: string, content: unknown[]) =>
  ({
    id,
    type: "assistant",
    agent: "general",
    model: { id: "m", providerID: "p" },
    content,
    time: { created: 1 },
  }) as unknown as SessionMessageInfo

describe("work count (#1021)", () => {
  test("a plain call is one call; a code call is the calls made inside it", () => {
    expect(toolCalls(tool("read"))).toBe(1)
    expect(toolCalls(tool("execute", { toolCalls: [{}, {}, {}] }))).toBe(3)
    expect(toolCalls(tool("execute", { toolCalls: [] }))).toBe(1)
  })

  test("a helper's steps are its model rounds; its calls are every tool call in them", () => {
    const count = helperWork([
      { id: "u", type: "user", text: "review", time: { created: 0 } } as unknown as SessionMessageInfo,
      assistant("a1", [{ type: "text", text: "looking" }, tool("read"), tool("grep")]),
      assistant("a2", [tool("execute", { toolCalls: [{}, {}] })]),
      assistant("a3", [{ type: "text", text: "done" }]),
    ])
    expect(count).toEqual({ steps: 3, calls: 4 })
  })
})

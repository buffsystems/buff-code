// Хвост после сжатия (#1142): свежие результаты инструментов остаются целыми в пределах запаса
// хвоста, обрезаются только более старые — иначе модель сразу перечитывает то же самое.
import { expect, test } from "bun:test"
import { DateTime, Schema } from "effect"
import { Agent } from "@opencode/core/agent"
import { SessionCompaction } from "@opencode/core/session/compaction"
import { SessionMessage } from "@opencode/core/session/message"

const user = (text: string) =>
  Schema.decodeUnknownSync(SessionMessage.User)({
    id: SessionMessage.ID.create(),
    type: "user",
    text,
    time: { created: 0 },
  })

const reads = (...outputs: string[]) => ({
  ...Schema.decodeUnknownSync(SessionMessage.Assistant)({
    id: SessionMessage.ID.create(),
    type: "assistant",
    agent: Agent.defaultID,
    model: { id: "test-model", providerID: "test-provider" },
    content: [],
    time: { created: 0, completed: 0 },
  }),
  content: outputs.map((text, index) =>
    SessionMessage.AssistantTool.make({
      type: "tool",
      id: `call_${index}`,
      name: "read",
      state: { status: "completed", input: { path: `file${index}` }, content: [{ type: "text", text }] },
      time: { created: DateTime.makeUnsafe(0) },
    }),
  ),
})

const body = (letter: string, length: number) => letter.repeat(length)

test("the newest tool results stay whole within the tail allowance", () => {
  const history = SessionCompaction.splitHistory(
    [user("old"), reads("x"), user("go"), reads(body("a", 6_000), body("b", 6_000))],
    10_000,
  )
  expect(history?.recent).toContain(body("a", 6_000))
  expect(history?.recent).toContain(body("b", 6_000))
  expect(history?.recent).not.toContain("[truncated]")
})

test("beyond the allowance older results are cut first", () => {
  const history = SessionCompaction.splitHistory(
    [user("old"), reads("x"), user("go"), reads(body("a", 6_000), body("b", 6_000), body("c", 6_000))],
    3_500,
  )
  expect(history?.recent).toContain(body("c", 6_000))
  expect(history?.recent).toContain(body("b", 6_000))
  expect(history?.recent).not.toContain(body("a", 2_001))
  expect(history?.recent).toContain(`${body("a", 2_000)}\n[truncated]`)
  expect(history?.recent.indexOf("aaa")).toBeLessThan(history?.recent.indexOf("bbb") ?? -1)
})

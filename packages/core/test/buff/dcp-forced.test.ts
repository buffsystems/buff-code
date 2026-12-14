// Принудительное сжатие плагином (#1142): на пороге страховки модель сначала обязана сжать
// историю инструментом плагина; пересказ встроенным сжатием — только если это не помогло.
import { describe, expect, test } from "bun:test"
import { DateTime, Schema } from "effect"
import { Agent } from "@opencode/core/agent"
import { BuffDcpForced } from "@opencode/core/buff/dcp-forced"
import { SessionMessage } from "@opencode/core/session/message"

const assistant = (...tools: { name: string; status: "completed" | "error" }[]) => ({
  ...Schema.decodeUnknownSync(SessionMessage.Assistant)({
    id: SessionMessage.ID.create(),
    type: "assistant",
    agent: Agent.defaultID,
    model: { id: "test-model", providerID: "test-provider" },
    content: [],
    time: { created: 0, completed: 0 },
  }),
  content: tools.map((tool, index) =>
    SessionMessage.AssistantTool.make({
      type: "tool",
      id: `call_${index}`,
      name: tool.name,
      state:
        tool.status === "completed"
          ? { status: "completed", input: {}, content: [{ type: "text", text: "ok" }] }
          : { status: "error", input: {}, error: { type: "unknown", message: "failed" } },
      time: { created: DateTime.makeUnsafe(0) },
    }),
  ),
})
const read = { name: "read", status: "completed" } as const
const compressed = { name: BuffDcpForced.TOOL, status: "completed" } as const
const tools = ["read", BuffDcpForced.TOOL]

describe("what to do when the history reaches the backstop", () => {
  test("without the plugin's tool the history is summarised", () => {
    expect(BuffDcpForced.decide([assistant(read)], ["read"])).toBe("summarise")
  })
  test("with it the model is first made to compress", () => {
    expect(BuffDcpForced.decide([assistant(read)], tools)).toBe("compress")
    expect(BuffDcpForced.decide([], tools)).toBe("compress")
  })
  test("right after a compression the next request shows what is left", () => {
    expect(BuffDcpForced.decide([assistant(read), assistant(compressed)], tools)).toBe("measure")
  })
  test("a compression that failed gives way to the summary", () => {
    const failed = { name: BuffDcpForced.TOOL, status: "error" } as const
    expect(BuffDcpForced.decide([assistant(read), assistant(failed)], tools)).toBe("summarise")
  })
  test("still over the backstop one request after a compression — the summary", () => {
    expect(BuffDcpForced.decide([assistant(compressed), assistant(read)], tools)).toBe("summarise")
  })
  test("an earlier compression does not count", () => {
    expect(BuffDcpForced.decide([assistant(compressed), assistant(read), assistant(read)], tools)).toBe("compress")
  })
})

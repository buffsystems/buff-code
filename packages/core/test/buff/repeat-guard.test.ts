// #1184: модель раз за разом вызывает один и тот же инструмент с теми же аргументами и получает
// тот же ответ (на стенде — 400 отправок одного файла). После порога ей подсказывают, после
// удвоенного — ход заканчивается её же текстом, без инструментов.
import { describe, expect, test } from "bun:test"
import { DateTime, Schema } from "effect"
import { Agent } from "@opencode/core/agent"
import { BuffRepeatGuard } from "@opencode/core/buff/repeat-guard"
import { SessionMessage } from "@opencode/core/session/message"

type Call = { name: string; input?: Record<string, unknown>; text?: string; failed?: boolean }

const assistant = (...calls: Call[]) => ({
  ...Schema.decodeUnknownSync(SessionMessage.Assistant)({
    id: SessionMessage.ID.create(),
    type: "assistant",
    agent: Agent.defaultID,
    model: { id: "test-model", providerID: "test-provider" },
    content: [],
    time: { created: 0, completed: 0 },
  }),
  content: calls.map((call, index) =>
    SessionMessage.AssistantTool.make({
      type: "tool",
      id: `call_${index}`,
      name: call.name,
      state: call.failed
        ? { status: "error", input: call.input ?? {}, error: { type: "unknown", message: call.text ?? "failed" } }
        : { status: "completed", input: call.input ?? {}, content: [{ type: "text", text: call.text ?? "ok" }] },
      time: { created: DateTime.makeUnsafe(0) },
    }),
  ),
})
const user = (text: string) =>
  Schema.decodeUnknownSync(SessionMessage.User)({
    id: SessionMessage.ID.create(),
    type: "user",
    text,
    time: { created: 0 },
  })

const send = { name: "send_file", input: { path: "a6-menu.md", note: "Меню" }, text: "Sent to the user: a6-menu.md" }
const times = (count: number, call: Call) => Array.from({ length: count }, () => assistant(call))

describe("how many times in a row the model repeated one call", () => {
  test("counts the same tool, arguments and result at the end of the turn", () => {
    expect(BuffRepeatGuard.run([user("send it"), ...times(4, send)])).toBe(4)
  })
  test("another tool, other arguments or another result start the count again", () => {
    expect(BuffRepeatGuard.run([...times(3, send), assistant({ name: "read" }), ...times(2, send)])).toBe(2)
    expect(BuffRepeatGuard.run([...times(3, send), assistant({ ...send, input: { path: "b.md" } })])).toBe(1)
    expect(BuffRepeatGuard.run([...times(3, send), assistant({ ...send, text: "Sent: another size" })])).toBe(1)
  })
  test("the order of the arguments' keys does not matter", () => {
    const swapped = { ...send, input: { note: "Меню", path: "a6-menu.md" } }
    expect(BuffRepeatGuard.run([assistant(send), assistant(swapped)])).toBe(2)
  })
  test("a new request from the person starts the count again", () => {
    expect(BuffRepeatGuard.run([...times(6, send), user("ещё раз"), ...times(2, send)])).toBe(2)
  })
  test("a failing call repeated the same way counts too", () => {
    const failing = { name: "edit", input: { path: "a" }, text: "Could not find oldString", failed: true }
    expect(BuffRepeatGuard.run(times(5, failing))).toBe(5)
  })
  test("calls of one answer are counted one by one", () => {
    expect(BuffRepeatGuard.run([assistant(send, send, send)])).toBe(3)
  })
  test("no calls, no repeats", () => {
    expect(BuffRepeatGuard.run([user("hi")])).toBe(0)
  })
})

describe("what the turn does about it", () => {
  test("below the limit nothing changes", () => {
    expect(BuffRepeatGuard.decide(times(4, send), 5)).toBe("none")
  })
  test("at the limit the model is told, and keeps its tools", () => {
    expect(BuffRepeatGuard.decide(times(5, send), 5)).toBe("hint")
    expect(BuffRepeatGuard.decide(times(9, send), 5)).toBe("hint")
  })
  test("at twice the limit the turn ends without tools", () => {
    expect(BuffRepeatGuard.decide(times(10, send), 5)).toBe("stop")
    expect(BuffRepeatGuard.decide(times(400, send), 5)).toBe("stop")
  })
  test("a limit of zero switches the guard off", () => {
    expect(BuffRepeatGuard.decide(times(400, send), 0)).toBe("none")
  })
})

describe("where the limit comes from", () => {
  test("the default is five", () => {
    expect(BuffRepeatGuard.limit([])).toBe(5)
    expect(BuffRepeatGuard.limit([undefined, {}])).toBe(5)
  })
  test("the last configuration that names it wins, zero included", () => {
    expect(BuffRepeatGuard.limit([{ tool_repeat_limit: 3 }, {}, { tool_repeat_limit: 8 }])).toBe(8)
    expect(BuffRepeatGuard.limit([{ tool_repeat_limit: 3 }, { tool_repeat_limit: 0 }])).toBe(0)
  })
})

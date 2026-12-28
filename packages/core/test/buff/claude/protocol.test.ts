import { describe, expect, test } from "bun:test"
import path from "node:path"
import { ClaudeProtocol } from "../../../src/buff/claude/protocol"
import { ClaudeTranslate } from "../../../src/buff/claude/translate"

// #1174: запись настоящего хода `claude -p` (2.1.346): запись файла с запросом разрешения, команда
// оболочки, ответ текстом.
const lines = (await Bun.file(path.join(import.meta.dir, "fixtures/turn-tool.jsonl")).text()).split("\n")
const decoded = lines.flatMap((line) => ClaudeProtocol.decode(line) ?? [])

describe("строки вывода claude", () => {
  test("ход читается: начало, события модели, запрос разрешения, результаты, лимит, итог", () => {
    const kinds = decoded.map((item) => ("subtype" in item ? `${item.type}/${item.subtype}` : item.type))
    expect(kinds[0]).toBe("system/init")
    expect(kinds.at(-1)).toBe("result/success")
    expect(kinds.filter((kind) => kind === "control_request")).toHaveLength(1)
    expect(kinds.filter((kind) => kind === "user")).toHaveLength(2)
    expect(kinds).toContain("rate_limit_event")
  })

  test("незнакомое событие и не-JSON пропускаются", () => {
    expect(ClaudeProtocol.decode('{"type":"system","subtype":"something_new","x":1}')).toBeUndefined()
    expect(ClaudeProtocol.decode("Warning: not json")).toBeUndefined()
    expect(ClaudeProtocol.decode("")).toBeUndefined()
  })

  test("запрос разрешения несёт имя инструмента, вход и id вызова", () => {
    const request = decoded.find((item) => item.type === "control_request")
    if (request?.type !== "control_request") throw new Error("no control request")
    expect(request.request.subtype).toBe("can_use_tool")
    expect(request.request.tool_name).toBe("Write")
    expect(request.request.input).toEqual({ file_path: "/work/proj/c.txt", content: "hi" })
  })

  test("итог хода несёт срок входа", () => {
    const result = decoded.at(-1)
    if (result?.type !== "result") throw new Error("no result")
    expect(result.is_error).toBe(false)
    expect(result.credential_expires_at).toMatch(/^20\d\d-/)
  })

  test("сообщение, набранное на ходу, уходит с пометкой доставить на ближайшей границе", () => {
    expect(JSON.parse(ClaudeProtocol.user([{ type: "text", text: "стой" }], { uuid: "u1" }))).toEqual({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "стой" }] },
      priority: "next",
      uuid: "u1",
    })
  })
})

describe("ход claude событиями модели", () => {
  // Каждый ответ модели — свой сборщик, как в движке.
  const steps = () => {
    const all: { events: { type: string }[]; finished: ClaudeTranslate.Finished | undefined }[] = []
    let current = ClaudeTranslate.message()
    let events: { type: string }[] = []
    for (const item of decoded) {
      if (item.type !== "stream_event") continue
      events.push(...current.push(item.event))
      if (!current.finished()) continue
      all.push({ events, finished: current.finished() })
      current = ClaudeTranslate.message()
      events = []
    }
    return all
  }

  test("три ответа модели — три шага: запись файла, команда, текст", () => {
    const all = steps()
    expect(all.map((step) => step.finished?.reason)).toEqual(["tool-calls", "tool-calls", "stop"])
    expect(all[0]!.finished!.tools.map((tool) => tool.name)).toEqual(["write"])
    expect(all[1]!.finished!.tools.map((tool) => tool.name)).toEqual(["shell"])
    expect(all[2]!.events.map((event) => event.type)).toEqual([
      "text-start",
      "text-delta",
      "text-delta",
      "text-delta",
      "text-delta",
      "text-delta",
      "text-end",
      "step-finish",
    ])
  })

  test("вызов инструмента объявляется с входом инструмента Buff Code", () => {
    const call = steps()[0]!.events.find((event) => event.type === "tool-call")
    expect(call).toMatchObject({ name: "write", input: { path: "/work/proj/c.txt", content: "hi" } })
  })

  test("расход шага: вход с кэшем и выход", () => {
    const used = steps()[0]!.finished!.usage!
    expect(used.cacheReadInputTokens).toBeGreaterThan(0)
    expect(used.inputTokens).toBe(
      (used.nonCachedInputTokens ?? 0) + (used.cacheReadInputTokens ?? 0) + (used.cacheWriteInputTokens ?? 0),
    )
    expect(used.outputTokens).toBeGreaterThan(0)
  })

  test("результаты инструментов читаются из сообщений Claude Code модели", () => {
    const users = decoded.flatMap((item) => (item.type === "user" ? ClaudeTranslate.results(item.message.content) : []))
    expect(users.map((item) => item.error)).toEqual([false, false])
    expect(users[1]!.content).toEqual([{ type: "text", text: "hi" }])
  })

  test("наш инструмент у Claude Code зовётся с приставкой сервера и возвращается под своим именем", () => {
    expect(ClaudeTranslate.tool("mcp__buff__send_file", { path: "a.txt" })).toEqual({
      name: "send_file",
      input: { path: "a.txt" },
      bridged: true,
    })
    expect(ClaudeTranslate.tool("Bash", { command: "ls" })).toMatchObject({ name: "shell", bridged: false })
  })

  test("пустое рассуждение в чат не попадает", () => {
    const one = ClaudeTranslate.message()
    const events = [
      { type: "message_start", message: { id: "m" } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "x" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
      { type: "message_stop" },
    ].flatMap((event) => one.push(event))
    expect(events.map((event) => event.type)).toEqual(["step-finish"])
  })
})

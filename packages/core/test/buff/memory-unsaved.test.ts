// #1262: модель собралась записать просьбу в память и ответила «запомнила» без вызова — ход продолжается один раз.
import { expect, test } from "bun:test"
import { BuffMemoryText } from "../../src/buff/memory-text"
import { BuffMemoryUnsaved } from "../../src/buff/memory-unsaved"

type Messages = Parameters<typeof BuffMemoryUnsaved.due>[0]
const user = { type: "user", text: "Запомни: отвечай коротко" }
const assistant = (...content: object[]) => ({ type: "assistant", content })
const thought = (text: string) => ({ type: "reasoning", text })
const said = { type: "text", text: "Запомнил." }
const call = (name: string) => ({ type: "tool", name, state: { status: "completed" } })
const due = (...messages: object[]) => BuffMemoryUnsaved.due(messages as unknown as Messages)

test("a memory call that was thought of and not made is due once", () => {
  const missed = assistant(thought("Need call memory_save first. Then reply."), said)
  expect(due(user, missed)).toBe(true)
  expect(due(user, missed, { type: "synthetic", text: BuffMemoryUnsaved.REMINDER }, assistant(said))).toBe(false)
})

test("nothing is due when the call was made, was not thought of, or belongs to an earlier turn", () => {
  expect(due(user, assistant(thought("memory_save"), call("memory_save")), assistant(said))).toBe(false)
  expect(due(user, assistant(thought("memory_save or update?"), call("memory_update")), assistant(said))).toBe(false)
  expect(due(user, assistant(thought("The user wants a short answer."), said))).toBe(false)
  expect(due(user, assistant(thought("I can check with memory_read."), said))).toBe(false)
  expect(due(user, assistant({ type: "text", text: "The tool is called memory_save." }))).toBe(false)
  expect(due(user, assistant(thought("memory_save"), said), user, assistant(said))).toBe(false)
})

test("only a chat that was given the memory rules is reminded", () => {
  expect(BuffMemoryUnsaved.ruled([{ text: "base" }, { text: BuffMemoryText.rules }])).toBe(true)
  expect(BuffMemoryUnsaved.ruled([{ text: "base" }, { text: BuffMemoryText.paused.note }])).toBe(false)
})

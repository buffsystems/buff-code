// Перенос настроек Claude Code и Codex (#1138): что показать в итоге и чьё предложение закрыть.
import { describe, expect, test } from "bun:test"
import { BuffHarnessImport } from "../src/buff-harness-import.js"

const mcp = { kind: "mcp" as const, moved: 2, already: 1, skipped: [] }
const job = (state: BuffHarnessImport.Chats["state"]): BuffHarnessImport.Chats => ({
  id: "j1",
  state,
  total: 5,
  done: 5,
  moved: 3,
  already: 1,
  skipped: [{ name: "gone", reason: "broken" }],
  started: 0,
})

describe("итог переноса (#1138)", () => {
  test("чаты ещё идут — только перенесённое сразу", () => {
    expect(BuffHarnessImport.resultGroups([mcp], job("running"))).toEqual([mcp])
    expect(BuffHarnessImport.resultGroups([mcp], undefined)).toEqual([mcp])
  })
  test("чаты кончились — их группа в конце", () => {
    expect(BuffHarnessImport.resultGroups([mcp], job("done"))).toEqual([
      mcp,
      { kind: "chats", moved: 3, already: 1, skipped: [{ name: "gone", reason: "broken" }] },
    ])
  })
})

describe("ответ дан где-то ещё (#1138)", () => {
  const open = { scope: "project" as const, projectID: "p1" }
  test("закрывает предложение того же места", () => {
    expect(BuffHarnessImport.answersOffer({ scope: "machine", answer: "declined" }, { scope: "machine" })).toBe(true)
    expect(BuffHarnessImport.answersOffer({ scope: "project", projectID: "p1", answer: "imported" }, open)).toBe(true)
  })
  test("чужой проект и другая область — нет", () => {
    expect(BuffHarnessImport.answersOffer({ scope: "project", projectID: "p2", answer: "imported" }, open)).toBe(false)
    expect(BuffHarnessImport.answersOffer({ scope: "machine", answer: "imported" }, open)).toBe(false)
  })
})

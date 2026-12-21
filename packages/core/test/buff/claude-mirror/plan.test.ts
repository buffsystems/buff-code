// autonomous-dev/cloud-front#1198: what a chat that follows a Claude Code dialog needs written,
// from its rows and the dialog as it reads now.
import { describe, expect, test } from "bun:test"
import { ClaudeMirrorPlan } from "../../../src/buff/claude-mirror/plan"

type Fresh = ClaudeMirrorPlan.Fresh
const user = (id: string, text: string): Fresh => ({ id, type: "user", created: 1, data: { text } })
const answer = (id: string, text: string, providerState?: unknown): Fresh => ({
  id,
  type: "assistant",
  created: 2,
  data: { content: [{ type: "text", text }], ...(providerState ? { providerState } : {}) },
})
const idle = (id: string): Fresh => ({ id, type: "idle", created: 3, data: { outcome: "succeeded" } })
const stored = (rows: Fresh[]) => rows.map(({ id, type, data }) => ({ id, type, data }))

describe("план записи чата, который идёт за диалогом Claude Code (#1198)", () => {
  test("ничего не изменилось — писать нечего", () => {
    const rows = [user("u1", "hi"), answer("a1", "hello", { session: "s", uuid: "x" }), idle("i1")]
    const again = [user("n1", "hi"), answer("n2", "hello", { session: "s", uuid: "x" }), idle("n3")]
    expect(ClaudeMirrorPlan.plan(stored(rows), again, { owned: false })).toEqual({ kind: "same" })
  })

  test("в Claude Code написали дальше — новые сообщения дописываются, прежние остаются со своими номерами", () => {
    const rows = [user("u1", "hi"), answer("a1", "hello", { session: "s", uuid: "x" }), idle("i1")]
    const now = [
      user("n1", "hi"),
      answer("n2", "hello"),
      idle("n3"),
      user("n4", "more"),
      answer("n5", "sure", { session: "s", uuid: "y" }),
    ]
    const plan = ClaudeMirrorPlan.plan(stored(rows), now, { owned: false })
    expect(plan).toEqual({
      kind: "write",
      // Отметка продолжения ушла с прежнего ответа на новый: прежний переписан на месте.
      update: [{ ...now[1]!, id: "a1" }],
      insert: [now[3]!, now[4]!],
      remove: [],
      tail: "n5",
      rows: 5,
    })
  })

  test("ответ дописывается — та же строка, тот же номер; отметка конца хода добавляется", () => {
    const rows = [user("u1", "hi"), answer("a1", "hel")]
    const now = [user("n1", "hi"), answer("n2", "hello"), idle("n3")]
    expect(ClaudeMirrorPlan.plan(stored(rows), now, { owned: true })).toEqual({
      kind: "write",
      update: [{ ...now[1]!, id: "a1" }],
      insert: [now[2]!],
      remove: [],
      tail: "n3",
      rows: 3,
    })
  })

  test("на месте отметки конца хода встал ответ — отметка убирается, дальше всё новое", () => {
    const rows = [user("u1", "hi"), idle("i1")]
    const now = [user("n1", "hi"), answer("n2", "hello"), idle("n3")]
    expect(ClaudeMirrorPlan.plan(stored(rows), now, { owned: true })).toEqual({
      kind: "write",
      update: [],
      insert: [now[1]!, now[2]!],
      remove: ["i1"],
      tail: "n3",
      rows: 3,
    })
  })

  test("после расхождения строки не переиспользуются: порядок строк — порядок диалога", () => {
    const rows = [user("u1", "hi"), idle("i1"), user("u2", "old")]
    const now = [user("n1", "hi"), answer("n2", "hello"), user("n3", "new")]
    const plan = ClaudeMirrorPlan.plan(stored(rows), now, { owned: true })
    expect(plan).toMatchObject({ kind: "write", update: [], insert: [now[1]!, now[2]!], remove: ["i1", "u2"] })
  })

  test("в Claude Code откатили диалог — лишний хвост убирается", () => {
    const rows = [user("u1", "hi"), answer("a1", "hello"), idle("i1"), user("u2", "more"), answer("a2", "x"), idle("i2")]
    const now = [user("n1", "hi"), answer("n2", "hello"), idle("n3")]
    expect(ClaudeMirrorPlan.plan(stored(rows), now, { owned: true })).toEqual({
      kind: "write",
      update: [],
      insert: [],
      remove: ["u2", "a2", "i2"],
      tail: "i1",
      rows: 3,
    })
  })

  test("чат продолжили в Buff Code (чужие строки в хвосте) — он живёт своей жизнью", () => {
    const rows = [user("u1", "hi"), answer("a1", "hello"), idle("i1"), user("u2", "asked in Buff Code")]
    const now = [user("n1", "hi"), answer("n2", "hello"), idle("n3"), user("n4", "asked in Claude Code")]
    expect(ClaudeMirrorPlan.plan(stored(rows), now, { owned: false })).toEqual({ kind: "foreign" })
  })

  test("чат, перенесённый раньше: в хвосте только его последний ответ и отметка — принимается", () => {
    const rows = [user("u1", "hi"), answer("a1", "hel"), idle("i1")]
    const now = [user("n1", "hi"), answer("n2", "hello"), idle("n3"), user("n4", "more")]
    expect(ClaudeMirrorPlan.plan(stored(rows), now, { owned: false })).toMatchObject({
      kind: "write",
      update: [
        { ...now[1]!, id: "a1" },
        { ...now[2]!, id: "i1" },
      ],
      insert: [now[3]!],
      remove: [],
    })
  })

  test("смена модели, агента, папки — не разговор: с диалогом не сравнивается", () => {
    const rows = [
      { id: "u1", type: "user", data: {} },
      { id: "m1", type: "model-switched", data: {} },
      { id: "g1", type: "agent-switched", data: {} },
      { id: "c1", type: "context-switched", data: {} },
      { id: "l1", type: "location-switched", data: {} },
      { id: "i1", type: "idle", data: {} },
    ]
    expect(ClaudeMirrorPlan.conversation(rows).map((row) => row.id)).toEqual(["u1", "i1"])
  })

  test("порядок ключей в записи не важен: строка из базы равна свежей", () => {
    const rows = [{ id: "u1", type: "user", data: { b: 1, a: { d: 1, c: 2 } } }]
    const now = [{ id: "n1", type: "user", created: 1, data: { a: { c: 2, d: 1 }, b: 1 } }]
    expect(ClaudeMirrorPlan.plan(rows, now, { owned: false })).toEqual({ kind: "same" })
  })
})

import { expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { finished, lastMessageLabel, seen, sessionRows, unreadSince, unviewed } from "./rows"

const now = new Date(2026, 10, 10, 12).getTime()
const session = (id: string, patch: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  projectID: "prj_1",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: now - 1000, updated: now - 1000 },
  title: id,
  location: { directory: "/repo" },
  ...patch,
})
const marks = BuffSessionMarks.EMPTY

test("a session of the setup agent is marked and lands in the Setup section, nowhere else (#860)", () => {
  const rows = sessionRows(
    [session("ses_work", { agent: "build" }), session("ses_setup", { agent: "setup" })],
    (item) => item.id,
  )
  expect(rows.map((row) => [row.id, row.setup])).toEqual([
    ["ses_work", false],
    ["ses_setup", true],
  ])
  const sections = BuffSessionMarks.sections(rows, marks, now, "", true)
  expect(sections[0]?.kind).toBe("setup")
  expect(sections[0]?.items.map((row) => row.id)).toEqual(["ses_setup"])
  expect(sections.slice(1).flatMap((section) => section.items.map((row) => row.id))).toEqual(["ses_work"])
})

// #922: под сессией — только дата последнего сообщения: сегодня — время, в этом году — день и месяц.
test("the last message's date: the time today, the day this year, the full date before", () => {
  expect(lastMessageLabel(new Date(2026, 10, 10, 9, 5).getTime(), now, "ru")).toBe("09:05")
  expect(lastMessageLabel(new Date(2026, 10, 3, 9, 5).getTime(), now, "ru")).toBe("3 нояб.")
  expect(lastMessageLabel(new Date(2025, 10, 3, 9, 5).getTime(), now, "ru")).toBe("3 нояб. 2025 г.")
  expect(lastMessageLabel(new Date(2026, 10, 3, 9, 5).getTime(), now, "en")).toBe("Nov 3")
})

// #1031: «Недавние» — все чаты машины, кто бы их ни начал: телефон кладёт чат в канонический путь проекта,
// а окно могло открыть проект по ссылке или подпапкой; чат вне проектов — в домашней папке. Строки не
// фильтруются по проектам окна.
test("every chat of the machine is a row: a phone chat at the canonical path and one outside projects", () => {
  const rows = sessionRows(
    [
      session("ses_phone", { projectID: "prj_real", location: { directory: "/data/real" } }),
      session("ses_home", { projectID: "prj_home", location: { directory: "/home/me" } }),
    ],
    (item) => item.id,
  )
  const sections = BuffSessionMarks.sections(rows, marks, now, "", true)
  expect(sections.flatMap((section) => section.items.map((row) => row.id))).toEqual(["ses_phone", "ses_home"])
})

// #1031: значок у завершённого хода — из сессии движка: исход хода и «просмотрен ли ответ».
test("a finished turn: unread until viewed, never for the chat on screen; the outcome decides the rest", () => {
  const done = session("ses_done", { outcome: "succeeded", time: { created: 1, updated: 9, idle: 9 } })
  expect(finished(done, false, 0)).toEqual({ unread: true, failed: false, stopped: false, done: true })
  expect(finished(done, true, 0).unread).toBe(false)
  expect(finished({ ...done, time: { ...done.time, viewed: 9 } }, false, 0).unread).toBe(false)
  expect(finished(session("ses_stop", { outcome: "interrupted" }), false, 0)).toMatchObject({ stopped: true })
  expect(finished(session("ses_fail", { outcome: "failed" }), false, 0)).toMatchObject({ failed: true })
  expect(finished(session("ses_new"), false, 0)).toEqual({ unread: false, failed: false, stopped: false, done: false })
})

// #1031: до этой версии окно не отмечало просмотр — старые ходы не загораются «не прочитано» разом.
test("only a turn ended after the window began marking views can be unread", () => {
  const done = session("ses_done", { outcome: "succeeded", time: { created: 1, updated: 9, idle: 9 } })
  expect(finished(done, false, 10)).toMatchObject({ unread: false, done: true })
  const kept = new Map<string, string>()
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  }
  expect(unreadSince(storage, 100)).toBe(100)
  expect(unreadSince(storage, 500)).toBe(100)
  const blocked = {
    getItem: () => {
      throw new Error("blocked")
    },
    setItem: () => undefined,
  }
  expect(unreadSince(blocked, 7)).toBe(7)
})

test("a chat needs a view mark when its last turn ended after the last view", () => {
  expect(unviewed(session("ses_a", { time: { created: 1, updated: 9, idle: 9 } }))).toBe(9)
  expect(unviewed(session("ses_b", { time: { created: 1, updated: 9, idle: 9, viewed: 9 } }))).toBeUndefined()
  expect(unviewed(session("ses_c"))).toBeUndefined()
})

test("a chat viewed on the phone is seen in the window; an engine that keeps no turn end cannot tell", () => {
  expect(seen(session("ses_a", { time: { created: 1, updated: 9, idle: 9 } }))).toBe(false)
  expect(seen(session("ses_b", { time: { created: 1, updated: 9, idle: 9, viewed: 9 } }))).toBe(true)
  expect(seen(session("ses_c"))).toBe(false)
})

test("a row's time is its last change, else its creation", () => {
  const [row] = sessionRows([session("ses_new", { time: { created: 5 } as SessionInfo["time"] })], () => "New")
  expect(row).toMatchObject({ title: "New", updated: 5, setup: false })
})

test("a run's chat carries its automation; another chat carries none (#1100)", () => {
  const rows = sessionRows(
    [
      session("ses_run", { metadata: { buffAutomation: { id: "auto_1", run: "run_1", title: "Почта" } } }),
      session("ses_chat"),
    ],
    (item) => item.id,
  )
  expect(rows.map((row) => row.run)).toEqual([{ automation: "auto_1", run: "run_1", title: "Почта" }, undefined])
})

// #1231: a chat at work is dated by the present, any other by its last message.
test("a chat the AI answers in now is as of now", () => {
  const sessions = [session("ses_works"), session("ses_done")]
  const rows = sessionRows(sessions, (item) => item.id, new Set(["ses_works"]), now)
  expect(rows.map((row) => row.updated)).toEqual([now, now - 1000])
})

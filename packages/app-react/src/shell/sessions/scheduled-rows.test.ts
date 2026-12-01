import { expect, test } from "bun:test"
import type { BuffAutomation } from "@opencode/schema/buff-automation"
import { scheduledRows } from "./scheduled-rows"

const automation = (id: string, patch: Partial<BuffAutomation.Automation> = {}): BuffAutomation.Automation => ({
  id,
  title: id,
  prompt: "p",
  schedule: { kind: "interval", every: 1, unit: "hours" },
  directory: "/w",
  mode: "ask",
  paused: false,
  created: 0,
  anchor: 0,
  next: 100,
  count: 0,
  ...patch,
})

// #1031: «Запланированные» как в Claude Code — идущий и ждущий запуск сверху, затем ближайший срок,
// приостановленные внизу; значок — по последнему запуску, если он идёт, ждёт человека или упал.
test("scheduled: the running and the waiting first, then the nearest due, the paused last", () => {
  const run = (status: BuffAutomation.RunStatus) => ({
    id: "r",
    automation: "a",
    due: 0,
    started: 0,
    status,
    source: "schedule" as const,
  })
  const rows = scheduledRows([
    automation("later", { next: 300 }),
    automation("paused", { next: 50, paused: true }),
    automation("soon", { next: 200, last: run("succeeded") }),
    automation("going", { next: 900, last: run("running") }),
    automation("broke", { next: 800, last: run("failed") }),
  ])
  expect(rows.map((row) => [row.automation.id, row.status])).toEqual([
    ["going", "running"],
    ["soon", undefined],
    ["later", undefined],
    ["broke", "failed"],
    ["paused", undefined],
  ])
})

test("a waiting run needs the person", () => {
  const [row] = scheduledRows([
    automation("ask", {
      last: { id: "r", automation: "ask", due: 0, started: 0, status: "waiting", source: "manual" },
    }),
  ])
  expect(row?.status).toBe("permission")
})

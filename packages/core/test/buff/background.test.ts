// Фоновая работа (#456): остановленная человеком не будит модель; остановка — по идентификатору.
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { SubagentCompletion } from "../../src/session/subagent-completion"
import { BuffBackground } from "@opencode/schema/buff-background"
import { ClaudeTasks } from "../../src/buff/claude/tasks"
import { BuffBackgroundStop } from "../../src/buff/background"

const recovery = {
  kind: "subagent" as const,
  parentSessionID: "ses_parent",
  childSessionID: "ses_child",
  agent: "general",
  description: "Inspect logs",
}

function deliver(status: "completed" | "cancelled") {
  const seen: Array<Record<string, unknown>> = []
  const sessions = { synthetic: (input: Record<string, unknown>) => Effect.sync(() => void seen.push(input)) }
  const jobs = { completeBackground: () => Effect.void }
  Effect.runSync(
    SubagentCompletion.deliver(sessions as never, jobs as never, { status, output: "done", recovery } as never),
  )
  return seen[0]!
}

describe("a background subagent's result", () => {
  test("stopped by the person — recorded, the parent is not woken", () => {
    const input = deliver("cancelled")
    expect(input.resume).toBe(false)
    expect(String(input.text)).toContain("Subagent cancelled: stopped by the user.")
  })
  test("finished by itself — the parent is woken, as before", () => {
    const input = deliver("completed")
    expect(input.resume).toBeUndefined()
    expect(String(input.text)).toContain("done")
  })
})

function world(job?: { type: string; status: string }) {
  const calls: string[] = []
  return {
    calls,
    deps: {
      job: (id: string) => Effect.succeed(job ? { id, ...job } : undefined),
      cancel: (id: string) => Effect.sync(() => void calls.push(`cancel ${id}`)),
      interrupt: (id: string) => Effect.sync(() => void calls.push(`interrupt ${id}`)),
      removeShell: (id: string) => Effect.sync(() => void calls.push(`remove ${id}`)),
    },
  }
}

describe("chats whose background work still goes (#1215)", () => {
  const shell = (id: string, sessionID: string) => ({
    id,
    recovery: { kind: "shell", sessionID, shellID: id, command: "make" },
  })
  const ask = (pending: unknown[], jobs: Record<string, string>) =>
    Effect.runSync(
      BuffBackgroundStop.waiting({
        pending: Effect.succeed(pending as never),
        job: (id) => Effect.succeed(jobs[id] ? { type: "shell", status: jobs[id], started_at: 5 } : undefined),
      }),
    )

  test("a command names its chat, an agent the chat that started it; each chat once", () => {
    const pending = [shell("sh_1", "ses_a"), shell("sh_2", "ses_a"), { id: "ses_child", recovery }]
    expect(ask(pending, { sh_1: "running", sh_2: "running", ses_child: "running" }).sessions).toEqual([
      "ses_a",
      "ses_parent",
    ])
  })
  test("ended work whose end the chat was not told yet does not count", () => {
    expect(ask([shell("sh_1", "ses_a"), shell("sh_2", "ses_b")], { sh_1: "cancelled" })).toEqual({
      sessions: [],
      tasks: [],
    })
  })
  test("a Claude Code task counts while it runs", () => {
    ClaudeTasks.running.set("cct_1", { parent: "ses_claude", stop: Effect.void })
    expect(ask([], {}).sessions).toEqual(["ses_claude"])
    ClaudeTasks.running.delete("cct_1")
    expect(ask([], {}).sessions).toEqual([])
  })
  test("each running task is named with its chat, its words and its start (#1226)", () => {
    const info = { id: "t", kind: "shell" as const, publicID: "cct_1", description: "Wait for CI", started: 7 }
    ClaudeTasks.running.set("cct_1", { parent: "ses_claude", stop: Effect.void, background: info })
    // An agent the turn itself waits for is no background task.
    ClaudeTasks.running.set("ses_fg", { parent: "ses_claude", stop: Effect.void })
    const { tasks } = ask([shell("sh_1", "ses_a"), { id: "ses_child", recovery }], {
      sh_1: "running",
      ses_child: "running",
    })
    ClaudeTasks.running.clear()
    expect(tasks).toEqual([
      { id: "sh_1", sessionID: "ses_a", kind: "command", title: "make", started: 5 },
      { id: "ses_child", sessionID: "ses_parent", kind: "agent", title: "Inspect logs", started: 5 },
      { id: "cct_1", sessionID: "ses_claude", kind: "command", title: "Wait for CI", started: 7 },
    ])
    expect(BuffBackground.counts(tasks).get("ses_claude")).toBe(1)
  })
})

describe("stopping by id", () => {
  test("a background command: its job is cancelled — the command is killed with it", () => {
    const { calls, deps } = world({ type: "shell", status: "running" })
    expect(Effect.runSync(BuffBackgroundStop.stop(deps, "sh_1"))).toEqual({ stopped: true })
    expect(calls).toEqual(["cancel sh_1"])
  })
  test("a background agent: its session is interrupted and its job cancelled", () => {
    const { calls, deps } = world({ type: "subagent", status: "running" })
    expect(Effect.runSync(BuffBackgroundStop.stop(deps, "ses_child"))).toEqual({ stopped: true })
    expect(calls).toEqual(["interrupt ses_child", "cancel ses_child"])
  })
  test("a command the person ran themselves has no job: it is removed", () => {
    const { calls, deps } = world()
    expect(Effect.runSync(BuffBackgroundStop.stop(deps, "sh_2"))).toEqual({ stopped: true })
    expect(calls).toEqual(["remove sh_2"])
  })
  test("an agent session with no job (started in the foreground) is interrupted", () => {
    const { calls, deps } = world()
    expect(Effect.runSync(BuffBackgroundStop.stop(deps, "ses_fg"))).toEqual({ stopped: true })
    expect(calls).toEqual(["interrupt ses_fg"])
  })
  test("work already finished is left alone", () => {
    const { calls, deps } = world({ type: "shell", status: "completed" })
    expect(Effect.runSync(BuffBackgroundStop.stop(deps, "sh_3"))).toEqual({ stopped: false })
    expect(calls).toEqual([])
  })
})

import { describe, expect, test } from "bun:test"
import path from "node:path"
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import type { SessionTransfer } from "@opencode/schema/session-transfer"
import { HarnessImport } from "../../../src/buff/harness-import/index"
import { home } from "./fixture"

describe("перенос чатов (#1138)", () => {
  test("в фоне: ход «N из M», пропуск с причиной, журнал; повтор — без дублей", async () => {
    await using h = await home("machine")
    const env = h.env()
    const scanned = await HarnessImport.scanMachine(
      env,
      [...(await HarnessImport.claudeChats(env.homes.claude)), ...(await HarnessImport.codexChats(env.homes.codex))],
      new Set(),
    )
    const applied = await HarnessImport.apply(
      { env, resolveProject: async () => {} },
      scanned,
      new Set(scanned.groups.find((g) => g.kind === "chats")!.entries.flatMap((e) => e.children!.map((c) => c.key))),
    )
    expect(applied.chats).toHaveLength(4)

    const imported: SessionTransfer.Data[] = []
    const saved: BuffHarnessImport.Chats[] = []
    let clock = 0
    const deps = (convert: HarnessImport.ConvertChat): HarnessImport.ChatDeps => ({
      convert,
      importSession: async (data) => {
        imported.push(data)
        return `ses_${imported.length}`
      },
      data: h.data,
      home: h.home,
      t: env.t,
      now: () => (clock += 1000),
      save: (job) => saved.push(job),
    })
    const real = deps(async (input) => {
      if (input.ref.title === "Windows path chat") throw new HarnessImport.ChatUnreadable(input.empty)
      return HarnessImport.convertChat(input)
    })
    const job = await HarnessImport.runChats(
      real,
      HarnessImport.freshChats("j1", 4, applied.chatsBefore, 0),
      applied.chats,
    )
    expect(job).toMatchObject({ id: "j1", state: "done", total: 4, done: 4, moved: 3, already: 0 })
    expect(job.skipped).toEqual([{ name: "Outside projects · Windows path chat", reason: "the chat file is empty" }])
    expect(saved.at(-1)).toEqual(job)
    expect(saved.map((s) => s.done)).toEqual([1, 2, 3, 4, 4])

    // Чаты — в своих проектах, с метками источника и исходными датами.
    const redis = imported.find((data) => data.info.title === "A mail queue on Redis")!
    expect(String(redis.info.location.directory)).toBe(path.join(h.home, "work", "shop-api"))
    expect(String(redis.info.time.created)).toContain("2026-11-12T09:00:00.000Z")
    expect(redis.messages.length).toBeGreaterThan(0)
    const codex = imported.find((data) => data.info.title === "Analyse the deploy process")!
    expect(String(codex.info.location.directory)).toBe(path.join(h.home, "work", "data-pipeline"))

    const ledger = await HarnessImport.Ledger.read(h.data)
    expect(Object.keys(ledger.chats).sort()).toEqual([
      "claude:5f0c4e6e-1111-4c2b-9a4e-0d6a1b2c3d4e",
      "claude:9b8c7d6e-3333-4c2b-9a4e-0d6a1b2c3d4e",
      "codex:01a10be4-1210-7b41-9987-dd56667da408",
    ])

    // Повтор: пришедшие — «уже есть» в предложении и «уже было» в переносе.
    const again = await HarnessImport.runChats(
      real,
      HarnessImport.freshChats("j2", 4, { already: 0, skipped: [] }, 0),
      applied.chats,
    )
    expect(again).toMatchObject({ state: "done", moved: 0, already: 3 })
    expect(imported).toHaveLength(3)
  })
})

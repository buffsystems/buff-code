// Учёт фоновых проходов памяти (#1137): замок на каталог, журнал с полным набором метрик, расход.
import { expect, test } from "bun:test"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffMemoryPassLedger } from "../../src/buff/memory-pass-ledger"

test("the lock lets one engine in; a lock whose owner is gone or that is too old is taken over", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "memory-lock-"))
  const first = await BuffMemoryPassLedger.lock(dir, { now: 1000, pid: process.pid })
  expect(first).toBeDefined()
  expect(await BuffMemoryPassLedger.lock(dir, { now: 2000, pid: process.pid })).toBeUndefined()
  await first!.release()
  const again = await BuffMemoryPassLedger.lock(dir, { now: 3000, pid: process.pid })
  expect(again).toBeDefined()
  await again!.release()
  // Владелец умер: такого процесса нет.
  await writeFile(path.join(dir, BuffMemoryPassLedger.LOCK), JSON.stringify({ pid: 2 ** 22 + 7, at: 4000 }))
  const taken = await BuffMemoryPassLedger.lock(dir, { now: 5000, pid: process.pid })
  expect(taken).toBeDefined()
  await taken!.release()
  // Владелец жив, но замок старше предела.
  await writeFile(path.join(dir, BuffMemoryPassLedger.LOCK), JSON.stringify({ pid: process.pid, at: 0 }))
  expect(
    await BuffMemoryPassLedger.lock(dir, { now: BuffMemoryPassLedger.LOCK_STALE_MS + 1, pid: process.pid }),
  ).toBeDefined()
})

test("every pass is written down with the full set of metrics and summed per chat and per project", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "memory-ledger-"))
  const pass = (kind: "extraction" | "consolidation", chat: string | undefined, total: number) =>
    BuffMemoryPassLedger.record(dir, {
      kind,
      ...(chat ? { chat } : {}),
      started: 1000,
      finished: 1500,
      outcome: "done",
      tokens: { input: total - 10, output: 10, cache: 4, total },
      files: { added: 1, deleted: 0, modified: 2 },
      lines: { added: 7, deleted: 3 },
      investigations: { done: 0, active: 0 },
    })
  await pass("extraction", "ses_a", 100)
  await pass("extraction", "ses_a", 50)
  await pass("extraction", "ses_b", 30)
  await pass("consolidation", undefined, 400)
  const lines = (await readFile(path.join(dir, BuffMemoryPassLedger.LEDGER), "utf8")).trim().split("\n")
  expect(lines).toHaveLength(4)
  expect(JSON.parse(lines[0]!)).toMatchObject({
    kind: "extraction",
    chat: "ses_a",
    elapsedMs: 500,
    tokens: { total: 100 },
    investigations: { done: 0, active: 0 },
  })
  // Вопрос без прохода стоит токенов, но проходом не считается.
  await BuffMemoryPassLedger.record(dir, {
    kind: "extraction",
    chat: "ses_c",
    started: 1,
    finished: 2,
    outcome: "no-write",
    tokens: { input: 5, output: 1, cache: 0, total: 6 },
    files: { added: 0, deleted: 0, modified: 0 },
    lines: { added: 0, deleted: 0 },
    investigations: { done: 0, active: 0 },
  })
  expect((await BuffMemoryPassLedger.summary(dir)).chats.ses_c).toEqual({
    passes: 0,
    tokens: { input: 5, output: 1, cache: 0, total: 6 },
  })
  const summary = await BuffMemoryPassLedger.summary(dir)
  expect(summary.extraction).toEqual({ passes: 3, tokens: { input: 155, output: 31, cache: 12, total: 186 } })
  expect(summary.consolidation).toEqual({ passes: 1, tokens: { input: 390, output: 10, cache: 4, total: 400 } })
  expect(summary.chats.ses_a).toEqual({ passes: 2, tokens: { input: 130, output: 20, cache: 8, total: 150 } })
  expect(summary.lastConsolidation).toBe(1500)
  expect(await BuffMemoryPassLedger.summary(path.join(dir, "nowhere"))).toMatchObject({ extraction: { passes: 0 } })
})

test("what a pass changed is measured from the directory itself: files and lines", () => {
  const before = { "a.md": "one\ntwo\n", "b.md": "gone\n", "MEMORY.md": "- a\n- b\n" }
  const after = { "a.md": "one\nthree\nfour\n", "c.md": "new\n", "MEMORY.md": "- a\n- c\n" }
  expect(BuffMemoryPassLedger.changed(before, after)).toEqual({
    files: { added: 1, deleted: 1, modified: 2 },
    lines: { added: 4, deleted: 3 },
  })
  expect(BuffMemoryPassLedger.changed(before, before)).toEqual({
    files: { added: 0, deleted: 0, modified: 0 },
    lines: { added: 0, deleted: 0 },
  })
})

// Фоновые проходы памяти (#1137, §10.4–10.5 задания): настройки и когда идут.
import { expect, test } from "bun:test"
import { BuffMemoryPasses } from "../../src/buff/memory-passes"

const on = BuffMemoryPasses.settings([], {})
const HOUR = 3_600_000

test("both passes are on by default; the config and the operator's environment turn them off", () => {
  expect(on).toEqual({
    extraction: true,
    consolidation: true,
    consolidationMinHours: 24,
    consolidationMinChats: 5,
    extractionGate: true,
    extractionMessages: 20,
    extractionMaxSteps: 6,
    extractionMaxChars: 24_000,
    idleMinutes: 15,
    minIntervalMinutes: 60,
    usageMaxPercent: 75,
  })
  expect(
    BuffMemoryPasses.settings(
      [{ extraction_gate: false, extraction_messages: 8, extraction_max_steps: 3 }],
      {},
      { memoryExtractionMessages: 12 },
    ),
  ).toMatchObject({ extractionGate: false, extractionMessages: 12, extractionMaxSteps: 3 })
  // Числа оператора машины главнее конфигурации.
  expect(
    BuffMemoryPasses.settings(
      [{ consolidation_min_hours: 2, extraction_max_chars: 500 }],
      {},
      {
        memoryConsolidationMinHours: 48,
        memoryConsolidationMinChats: 7,
      },
    ),
  ).toMatchObject({ consolidationMinHours: 48, consolidationMinChats: 7, extractionMaxChars: 500 })
  expect(BuffMemoryPasses.settings([{ extraction: false }, { consolidation_min_chats: 9 }], {})).toMatchObject({
    extraction: false,
    consolidation: true,
    consolidationMinChats: 9,
  })
  // Окружение оператора главнее конфигурации.
  const env = { BUFF_MEMORY_EXTRACTION: "0", BUFF_MEMORY_CONSOLIDATION: "1" }
  expect(BuffMemoryPasses.settings([{ extraction: true, consolidation: false }], env)).toMatchObject({
    extraction: false,
    consolidation: true,
  })
  expect(BuffMemoryPasses.settings([{ consolidation_min_hours: 2 }], {}).consolidationMinHours).toBe(2)
  // #1147: простой, промежуток и потолок расхода подписки — из конфигурации, числа машины главнее.
  expect(
    BuffMemoryPasses.settings([{ idle_minutes: 5, min_interval_minutes: 30, usage_max_percent: 50 }], {}, {
      memoryIdleMinutes: 20,
    }),
  ).toMatchObject({ idleMinutes: 20, minIntervalMinutes: 30, usageMaxPercent: 50 })
})

const MINUTE = 60_000

test("#1147: a pass waits for the chat to be idle and comes at most once per interval", () => {
  // Ход кончился в 10:00 — проход в 10:15.
  expect(BuffMemoryPasses.wakeAt({ settings: on, turnEnded: 600 * MINUTE })).toBe(615 * MINUTE)
  // Прошлый проход этого чата в 9:30 — следующий не раньше 10:30, хотя простой набрался в 10:15.
  expect(BuffMemoryPasses.wakeAt({ settings: on, turnEnded: 600 * MINUTE, lastPass: 570 * MINUTE })).toBe(
    630 * MINUTE,
  )
  // Прошлый проход давно — решает простой.
  expect(BuffMemoryPasses.wakeAt({ settings: on, turnEnded: 600 * MINUTE, lastPass: 300 * MINUTE })).toBe(
    615 * MINUTE,
  )
})

test("#1147: background passes run only on the subscription and below its usage ceiling", () => {
  const paid = { settings: on, subscription: true, usedPct: 40 }
  expect(BuffMemoryPasses.billing(paid)).toEqual({ run: true })
  expect(BuffMemoryPasses.billing({ ...paid, usedPct: 75 })).toEqual({ run: true })
  expect(BuffMemoryPasses.billing({ ...paid, usedPct: 76 })).toEqual({ run: false, why: "usage-high" })
  // Расход не узнать — проход не тратит то, чего не видно.
  expect(BuffMemoryPasses.billing({ ...paid, usedPct: undefined })).toEqual({ run: false, why: "usage-unknown" })
  // Модели не из подписки: своих ключей человека фоновые проходы не тратят.
  expect(BuffMemoryPasses.billing({ ...paid, subscription: false })).toEqual({ run: false, why: "not-subscription" })
})

const turn = {
  settings: on,
  memory: "on" as "on" | "off" | "paused" | "read-only",
  subagent: false,
  savedByModel: false,
  newMessages: 2,
  userText: true,
  optedOut: false,
  running: false,
}

test("extraction runs after a turn only when there is something new and nothing forbids it", () => {
  expect(BuffMemoryPasses.extract(turn)).toEqual({ run: true })
  const no = (change: Partial<typeof turn>) => BuffMemoryPasses.extract({ ...turn, ...change })
  expect(no({ settings: { ...on, extraction: false } })).toEqual({ run: false, why: "switched-off" })
  expect(no({ memory: "off" })).toEqual({ run: false, why: "memory-off" })
  expect(no({ memory: "paused" })).toEqual({ run: false, why: "memory-paused" })
  expect(no({ memory: "read-only" })).toEqual({ run: false, why: "memory-read-only" })
  expect(no({ subagent: true })).toEqual({ run: false, why: "subagent-chat" })
  expect(no({ savedByModel: true })).toEqual({ run: false, why: "saved-in-turn" })
  expect(no({ newMessages: 0 })).toEqual({ run: false, why: "nothing-new" })
  // The model went on by itself (tools, a continuation): nothing new was said by the user.
  expect(no({ userText: false })).toEqual({ run: false, why: "no-user-text" })
  expect(no({ userText: false, savedByModel: true })).toEqual({ run: false, why: "saved-in-turn" })
  expect(no({ running: true })).toEqual({ run: false, why: "already-running" })
  // The user asked in this chat not to use memory: no pass in it any more.
  expect(no({ optedOut: true })).toEqual({ run: false, why: "opted-out" })
})

test("consolidation needs both: enough time since the last one and enough chats since", () => {
  const base = {
    settings: on,
    memory: "on" as "on" | "off" | "paused" | "read-only",
    now: 100 * HOUR,
    last: 70 * HOUR,
    chats: 5,
    memories: 12,
    changed: true,
  }
  expect(BuffMemoryPasses.consolidate(base)).toEqual({ run: true })
  // #1147: память не менялась с прошлой уборки — убирать нечего.
  expect(BuffMemoryPasses.consolidate({ ...base, changed: false })).toEqual({ run: false, why: "unchanged" })
  expect(BuffMemoryPasses.consolidate({ ...base, last: 90 * HOUR })).toEqual({ run: false, why: "too-soon" })
  expect(BuffMemoryPasses.consolidate({ ...base, chats: 4 })).toEqual({ run: false, why: "few-chats" })
  expect(BuffMemoryPasses.consolidate({ ...base, last: undefined })).toEqual({ run: true })
  expect(BuffMemoryPasses.consolidate({ ...base, memories: 1 })).toEqual({ run: false, why: "nothing-to-merge" })
  expect(BuffMemoryPasses.consolidate({ ...base, memory: "paused" })).toEqual({ run: false, why: "memory-paused" })
  expect(BuffMemoryPasses.consolidate({ ...base, memory: "off" })).toEqual({ run: false, why: "memory-off" })
  expect(BuffMemoryPasses.consolidate({ ...base, settings: { ...on, consolidation: false } })).toEqual({
    run: false,
    why: "switched-off",
  })
})

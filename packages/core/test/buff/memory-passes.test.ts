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
  }
  expect(BuffMemoryPasses.consolidate(base)).toEqual({ run: true })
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

export * as BuffMemoryPasses from "./memory-passes.js"

import type { ConfigMemory } from "@opencode/schema/config/memory"

/**
 * Фоновые проходы памяти (#1137): их настройки и когда они идут (замок и учёт — memory-pass-ledger.ts).
 *   - извлечение — после завершённого хода отдельный проход смотрит, что сказано с прошлого раза,
 *     и сохраняет то, что основная модель упустила;
 *   - уборка — изредка отдельный проход сводит повторы, правит устаревшее и держит оглавление в
 *     пределе.
 * Оба включены по умолчанию. Выключают: конфигурация (`memory.extraction`, `memory.consolidation`)
 * и оператор окружением (BUFF_MEMORY_EXTRACTION, BUFF_MEMORY_CONSOLIDATION: 0 — выключить,
 * 1 — включить; главнее конфигурации).
 */
export interface Settings {
  readonly extraction: boolean
  readonly consolidation: boolean
  /** Уборка не чаще, чем раз в столько часов. */
  readonly consolidationMinHours: number
  /** И не раньше, чем после стольких чатов с прошлой уборки. */
  readonly consolidationMinChats: number
  /** Перед проходом извлечения — короткий вопрос модели, есть ли что сохранять; проход идёт только на «да». */
  readonly extractionGate: boolean
  /** Сколько последних сообщений чата смотрит проход извлечения. */
  readonly extractionMessages: number
  /** Сколько шагов даётся проходу извлечения: дальше он останавливается. */
  readonly extractionMaxSteps: number
  /** Сколько знаков чата отдаётся проходу извлечения — второй, запасной предел. */
  readonly extractionMaxChars: number
}

export const DEFAULTS: Settings = {
  extraction: true,
  consolidation: true,
  consolidationMinHours: 24,
  consolidationMinChats: 5,
  extractionGate: true,
  extractionMessages: 20,
  extractionMaxSteps: 6,
  extractionMaxChars: 24_000,
}
export const ENV = { extraction: "BUFF_MEMORY_EXTRACTION", consolidation: "BUFF_MEMORY_CONSOLIDATION" } as const
/** Ключи пределов машины (BUFF_CLOUD_LIMITS) для чисел проходов. */
export const MACHINE_KEYS = {
  consolidationMinHours: "memoryConsolidationMinHours",
  consolidationMinChats: "memoryConsolidationMinChats",
  extractionMessages: "memoryExtractionMessages",
  extractionMaxSteps: "memoryExtractionMaxSteps",
  extractionMaxChars: "memoryExtractionMaxChars",
} as const
/** Ключ конфигурации (`memory.<ключ>`) каждого числа проходов. */
export const CONFIG_KEYS = {
  consolidationMinHours: "consolidation_min_hours",
  consolidationMinChats: "consolidation_min_chats",
  extractionMessages: "extraction_messages",
  extractionMaxSteps: "extraction_max_steps",
  extractionMaxChars: "extraction_max_chars",
} as const satisfies Record<keyof typeof MACHINE_KEYS, keyof ConfigMemory.Info>

const flag = (value: string | undefined) =>
  value === "0" || value === "false" ? false : value === "1" || value === "true" ? true : undefined

export function settings(
  config: readonly (Partial<ConfigMemory.Info> | undefined)[],
  env: Readonly<Record<string, string | undefined>>,
  machine: Readonly<Record<string, unknown>> = {},
): Settings {
  // Числа оператора машины (BUFF_CLOUD_LIMITS) главнее конфигурации — как у пределов оглавления.
  const sent = (key: string) => {
    const value = machine[key]
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
  }
  const last = <K extends keyof ConfigMemory.Info>(key: K) =>
    config.map((item) => item?.[key]).findLast((value) => value !== undefined)
  const pass = (name: "extraction" | "consolidation") =>
    flag(env[ENV[name]]) ?? last(name) ?? DEFAULTS[name]
  const number = (name: keyof typeof MACHINE_KEYS) =>
    sent(MACHINE_KEYS[name]) ?? last(CONFIG_KEYS[name]) ?? DEFAULTS[name]
  return {
    extraction: pass("extraction"),
    consolidation: pass("consolidation"),
    consolidationMinHours: number("consolidationMinHours"),
    consolidationMinChats: number("consolidationMinChats"),
    extractionGate: last("extraction_gate") ?? DEFAULTS.extractionGate,
    extractionMessages: number("extractionMessages"),
    extractionMaxSteps: number("extractionMaxSteps"),
    extractionMaxChars: number("extractionMaxChars"),
  }
}

type Memory = "on" | "off" | "paused" | "read-only"
export type Verdict = { readonly run: true } | { readonly run: false; readonly why: string }
const no = (why: string): Verdict => ({ run: false, why })

/** Идти ли извлечению после этого хода. */
export function extract(input: {
  readonly settings: Settings
  readonly memory: Memory
  /** Чат субагента: его ведёт другой чат, память — дело того. */
  readonly subagent: boolean
  /** Основная модель в этом ходе сама работала с памятью. */
  readonly savedByModel: boolean
  /** Сообщений с прошлого прохода. */
  readonly newMessages: number
  /** Среди них есть слова самого человека: ход, где модель лишь продолжала сама, смотреть незачем. */
  readonly userText: boolean
  /** Человек просил в этом чате не пользоваться памятью: проходов в нём больше нет. */
  readonly optedOut: boolean
  readonly running: boolean
}): Verdict {
  if (!input.settings.extraction) return no("switched-off")
  if (input.memory !== "on") return no(`memory-${input.memory}`)
  if (input.subagent) return no("subagent-chat")
  if (input.optedOut) return no("opted-out")
  if (input.running) return no("already-running")
  if (input.newMessages <= 0) return no("nothing-new")
  if (input.savedByModel) return no("saved-in-turn")
  if (!input.userText) return no("no-user-text")
  return { run: true }
}

/** Идти ли уборке: прошло достаточно времени И набралось достаточно чатов. Её ведёт чат, чей ход её вызвал: приостановленный — не ведёт. */
export function consolidate(input: {
  readonly settings: Settings
  readonly memory: Memory
  readonly now: number
  /** Когда закончилась прошлая уборка; не было — нет. */
  readonly last: number | undefined
  /** Чатов с прошлой уборки. */
  readonly chats: number
  readonly memories: number
}): Verdict {
  if (!input.settings.consolidation) return no("switched-off")
  if (input.memory !== "on") return no(`memory-${input.memory}`)
  if (input.memories < 2) return no("nothing-to-merge")
  if (input.chats < input.settings.consolidationMinChats) return no("few-chats")
  if (input.last !== undefined && input.now - input.last < input.settings.consolidationMinHours * 3_600_000)
    return no("too-soon")
  return { run: true }
}

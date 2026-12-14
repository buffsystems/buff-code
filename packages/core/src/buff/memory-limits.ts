export * as BuffMemoryLimits from "./memory-limits.js"

import { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"
import type { ConfigMemory } from "@opencode/schema/config/memory"

/**
 * Пределы оглавления памяти (#1137). У каждого — своё значение по умолчанию; его меняет
 * конфигурация (`memory.*`), а на облачной машине — пределы от оператора (BUFF_CLOUD_LIMITS), они
 * главнее. Ни один предел не отказывает в записи: за пределом оглавление идёт в чат частью, а
 * модели сказано его сократить.
 */
export interface Limits {
  /** Сколько строк оглавления идёт в чат. */
  readonly indexMaxLines: number
  /** Сколько байт оглавления идёт в чат. */
  readonly indexMaxBytes: number
  /** Прежний предел машины в знаках (`memoryMaxChars`), когда оператор его назвал. */
  readonly indexMaxChars?: number
  /** До скольких строк модель просят сократить оглавление, вышедшее за предел. */
  readonly indexTargetLines: number
  /** С какой доли предела, в процентах, модели напоминают сократить оглавление. */
  readonly indexNearPercent: number
  /** Длина строки оглавления, которой модель просят держаться. */
  readonly indexLineSoftChars: number
  /** Длина строки оглавления, с которой модели говорят, что строка длинна. */
  readonly indexLineWarnChars: number
}

export const DEFAULTS: Limits = {
  indexMaxLines: 200,
  indexMaxBytes: 25_000,
  indexTargetLines: 140,
  indexNearPercent: 90,
  indexLineSoftChars: 150,
  indexLineWarnChars: 200,
}

/** Ключ конфигурации (`memory.<ключ>`) и ключ пределов машины для каждого предела. */
export const KEYS = {
  indexMaxLines: { config: "index_max_lines", machine: "memoryIndexMaxLines" },
  indexMaxBytes: { config: "index_max_bytes", machine: "memoryIndexMaxBytes" },
  indexTargetLines: { config: "index_target_lines", machine: "memoryIndexTargetLines" },
  indexNearPercent: { config: "index_near_percent", machine: "memoryIndexNearPercent" },
  indexLineSoftChars: { config: "index_line_soft_chars", machine: "memoryIndexLineSoftChars" },
  indexLineWarnChars: { config: "index_line_warn_chars", machine: "memoryIndexLineWarnChars" },
} as const satisfies Record<
  Exclude<keyof Limits, "indexMaxChars">,
  { config: keyof ConfigMemory.Info; machine: string }
>

/**
 * Прежний предел машины: знаков заметок в чате. Назван оператором — режет оглавление и он, пока
 * оператор не назвал новый предел размера (`memoryIndexMaxBytes`): новый его заменяет.
 */
export const LEGACY_MACHINE_KEY = "memoryMaxChars"

const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined

/**
 * Пределы для этого запуска. `config` — разделы `memory` конфигурации по порядку (поздний главнее);
 * `machine` — что прислал оператор. Цель сокращения всегда ниже предела строк: иначе просьба
 * «сократи до N» ничего бы не давала.
 */
export function resolve(
  config: readonly (Partial<ConfigMemory.Info> | undefined)[],
  machine: Readonly<Record<string, unknown>> = {},
): Limits {
  const pick = (name: keyof typeof KEYS) =>
    positive(machine[KEYS[name].machine]) ??
    config.map((item) => positive(item?.[KEYS[name].config])).findLast((value) => value !== undefined) ??
    DEFAULTS[name]
  const indexMaxLines = pick("indexMaxLines")
  const target = pick("indexTargetLines")
  const chars = positive(machine[KEYS.indexMaxBytes.machine]) ? undefined : positive(machine[LEGACY_MACHINE_KEY])
  return {
    indexMaxLines,
    indexMaxBytes: pick("indexMaxBytes"),
    ...(chars ? { indexMaxChars: chars } : {}),
    indexTargetLines: target < indexMaxLines ? target : Math.max(1, Math.floor((indexMaxLines * 7) / 10)),
    indexNearPercent: Math.min(100, pick("indexNearPercent")),
    indexLineSoftChars: pick("indexLineSoftChars"),
    indexLineWarnChars: pick("indexLineWarnChars"),
  }
}

/** Пределы в виде, в каком их берёт мера оглавления. */
export const index = (limits: Limits) => ({
  maxLines: limits.indexMaxLines,
  maxBytes: limits.indexMaxBytes,
  ...(limits.indexMaxChars === undefined ? {} : { maxChars: limits.indexMaxChars }),
})

export interface Review {
  readonly fitted: BuffMemoryEntry.Fitted
  /** За пределом — часть оглавления в чат не идёт; близко — пора сокращать. */
  readonly state: "ok" | "near" | "over"
  /** Сколько строк оглавления длиннее, чем следует. */
  readonly long: number
}

/** Оглавление против пределов: помещается ли в чат, близко ли к пределу, сколько строк слишком длинны. */
export function review(text: string, limits: Limits): Review {
  const fitted = BuffMemoryEntry.fit(text, index(limits))
  const near = BuffMemoryEntry.near(fitted, index(limits), limits.indexNearPercent)
  const lines = BuffMemoryEntry.loaded(text).split("\n")
  return {
    fitted,
    state: fitted.over ? "over" : near ? "near" : "ok",
    long: lines.filter((line) => line.length >= limits.indexLineWarnChars).length,
  }
}

/** Для списка записей: оглавление не помещается в чат. В пределе — ничего. */
export function over(review: Review): { over?: true } {
  return review.state === "over" && review.fitted.over ? { over: true } : {}
}

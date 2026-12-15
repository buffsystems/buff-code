// Пределы оглавления памяти (#1137): у каждого — значение по умолчанию, его меняет конфигурация,
// а на облачной машине — пределы от оператора.
import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Config } from "@opencode/schema/config"
import { BuffMemoryLimits } from "../../src/buff/memory-limits"
import { BuffMemoryText } from "../../src/buff/memory-text"
import { sentLimits } from "../../src/buff/mobile/api-machine"

test("the defaults are the ones of the specification", () => {
  expect(BuffMemoryLimits.resolve([])).toEqual({
    indexMaxLines: 200,
    indexMaxBytes: 25000,
    indexTargetLines: 140,
    indexNearPercent: 90,
    indexLineSoftChars: 150,
    indexLineWarnChars: 200,
  })
})

test("the configuration changes any of them; a later document wins; what is not a positive whole number is ignored", () => {
  const limits = BuffMemoryLimits.resolve([
    { index_max_lines: 300, index_max_bytes: 40000, index_line_soft_chars: 120 },
    undefined,
    { index_max_lines: 250, index_near_percent: 80 },
  ])
  expect(limits).toMatchObject({
    indexMaxLines: 250,
    indexMaxBytes: 40000,
    indexNearPercent: 80,
    indexLineSoftChars: 120,
  })
  expect(BuffMemoryLimits.resolve([{ index_max_lines: 0 }, { index_max_bytes: -5 }])).toEqual(BuffMemoryLimits.DEFAULTS)
})

test("a cloud machine's limits from the operator outrank the configuration", () => {
  const sent = sentLimits({
    BUFF_CLOUD_LIMITS: JSON.stringify({
      memoryIndexMaxLines: 100,
      memoryIndexMaxBytes: 12000,
      memoryIndexTargetLines: 60,
      memoryIndexNearPercent: 75,
      memoryIndexLineSoftChars: 100,
      memoryIndexLineWarnChars: 160,
    }),
  })
  expect(BuffMemoryLimits.resolve([{ index_max_lines: 300, index_target_lines: 200 }], sent)).toEqual({
    indexMaxLines: 100,
    indexMaxBytes: 12000,
    indexTargetLines: 60,
    indexNearPercent: 75,
    indexLineSoftChars: 100,
    indexLineWarnChars: 160,
  })
  expect(
    BuffMemoryLimits.resolve([{ index_max_lines: 300 }], sentLimits({ BUFF_CLOUD_LIMITS: "broken" })).indexMaxLines,
  ).toBe(300)
})

test("the old machine limit memoryMaxChars is still honoured — as a limit in characters beside the new ones", () => {
  const limits = BuffMemoryLimits.resolve(
    [],
    sentLimits({ BUFF_CLOUD_LIMITS: JSON.stringify({ memoryMaxChars: 4000 }) }),
  )
  expect(limits.indexMaxChars).toBe(4000)
  expect(limits.indexMaxBytes).toBe(25000)
  expect(BuffMemoryLimits.index(limits)).toEqual({ maxLines: 200, maxBytes: 25000, maxChars: 4000 })
  // Оператор назвал новый предел размера — прежний больше не режет.
  const both = sentLimits({ BUFF_CLOUD_LIMITS: JSON.stringify({ memoryMaxChars: 4000, memoryIndexMaxBytes: 30000 }) })
  expect(BuffMemoryLimits.resolve([], both)).toMatchObject({ indexMaxBytes: 30000 })
  expect("indexMaxChars" in BuffMemoryLimits.resolve([], both)).toBe(false)
  // Не назван оператором — своего значения движка у него больше нет.
  expect("indexMaxChars" in BuffMemoryLimits.resolve([], sentLimits({}))).toBe(false)
})

test("the target of a rewrite always stays under the line limit", () => {
  expect(BuffMemoryLimits.resolve([{ index_max_lines: 100 }]).indexTargetLines).toBe(70)
  expect(BuffMemoryLimits.resolve([{ index_max_lines: 100, index_target_lines: 50 }]).indexTargetLines).toBe(50)
})

test("every limit is a key of the configuration's memory section", () => {
  const info = Schema.decodeUnknownSync(Config.Info)({
    memory: Object.fromEntries(Object.values(BuffMemoryLimits.KEYS).map((key) => [key.config, 50])),
  })
  expect(Object.keys(info.memory ?? {}).sort()).toEqual(
    Object.values(BuffMemoryLimits.KEYS)
      .map((key) => key.config)
      .sort(),
  )
  expect(() => Schema.decodeUnknownSync(Config.Info)({ memory: { index_near_percent: 101 } })).toThrow()
})

// Что получает модель, когда оглавление не помещается (#1137, проверки T07–T11 задания).
const limits = BuffMemoryLimits.DEFAULTS
const index = (count: number, tail = "") =>
  Array.from({ length: count }, (_, i) => `- [e${i + 1}](e${i + 1}.md) — line ${i + 1}${tail}\n`).join("")
const shown = (text: string, with_ = limits) => BuffMemoryText.notes(BuffMemoryLimits.review(text, with_), with_)
const advice = (text: string, with_ = limits) =>
  BuffMemoryText.advice("project", BuffMemoryLimits.review(text, with_), with_)

test("an index within the limits goes to the chat whole, with no notice, and a write gets no advice", () => {
  expect(shown(index(200))).toEndWith(`line 200\n`)
  expect(shown(index(200))).not.toContain("was cut")
  expect(advice(index(100))).toBe("")
})

test("past the line limit the chat gets the first lines and a notice: how much was cut and what to do", () => {
  const text = shown(index(260))
  expect(text).toContain("line 200\n")
  expect(text).not.toContain("line 201\n")
  expect(text).toEndWith(
    "Only the first 200 of the 260 lines of this index are loaded: a chat gets at most 200 lines, and the rest (60) was cut. The memories past the cut are kept: read the whole list with memory_read and an empty note when the task may need them. To bring the index toward 140 lines, merge memories that state the same fact — not those that merely share a subject — into one. Remove a memory only when it is wrong now, never to make room.\n",
  )
})

test("past the size limit the notice names the size, and whole lines are kept", () => {
  const text = shown(index(150, " ".concat("x".repeat(180))))
  expect(text).toMatch(
    /Only the first \d+ of the 150 lines of this index are loaded: a chat gets at most 25000 bytes of it, the index is \d+, and the rest \(\d+ lines\) was cut\./,
  )
  expect(text).toContain("cut long descriptions down to one short line each")
  expect(shown(index(20), { ...limits, indexMaxChars: 100 })).toContain("at most 100 bytes of it")
})

test("the header of the index and its comments do not count against the limits", () => {
  const text = shown(`---\ntitle: x\n---\n<!-- ${"c".repeat(30000)} -->\n${index(200)}`)
  expect(text).not.toContain("was cut")
  expect(text).not.toContain("ccc")
})

test("a write that leaves the index over the limit is told to bring it down to the target", () => {
  expect(advice(index(205))).toBe(
    "The index of project memory is now 205 lines, over the 200 a chat gets: the lines past the limit are not loaded, but those memories are kept — memory_read with an empty note lists them all. Before going on, read that list and merge memories that state the same fact — not those that merely share a subject — into one, toward 140 lines: carry every detail of the others into one with memory_update, then remove the others with memory_forget. Remove nothing else unless it is wrong now, never to make room; if the index is still over after that, leave it and go on.",
  )
  expect(advice(index(150, " ".concat("x".repeat(180))))).toMatch(
    /^The index of project memory is now \d+ bytes, over the 25000 a chat gets/,
  )
  expect(advice(index(12), { ...limits, indexMaxLines: 10, indexTargetLines: 7 })).toContain("over the 10 a chat gets")
})

test("near the limit a write gets a softer reminder; long index lines are named with the length to keep", () => {
  expect(advice(index(185))).toBe(
    `The index of project memory is close to what a chat gets: 185 of 200 lines, ${new TextEncoder().encode(index(185)).length} of 25000 bytes. When this task allows, shorten long descriptions and merge memories that state the same fact — not those that merely share a subject — into one, toward about 140 lines. Remove a memory only when it is wrong now, never to make room.`,
  )
  expect(advice(index(179))).toBe("")
  expect(advice(index(3) + `- [long](long.md) — ${"д".repeat(200)}\n`)).toBe(
    "1 of the index lines of project memory are 200 characters or longer. An index line is the memory's name and description; keep each within 150 characters — move the detail into the body with memory_update.",
  )
  expect(advice(index(3) + `- [long](long.md) — ${"д".repeat(170)}\n`)).toBe("")
})

// Клиенту — что оглавление не помещается.
test("the listing says when the index is over its limit", () => {
  const limits = BuffMemoryLimits.resolve([{ index_max_lines: 3 }])
  const index = ["- [a](a.md) — a", "- [b](b.md) — b", "- [c](c.md) — c", "- [d](d.md) — d", "- [e](e.md) — e"].join(
    "\n",
  )
  expect(BuffMemoryLimits.over(BuffMemoryLimits.review(index, limits))).toEqual({ over: true })
  expect(BuffMemoryLimits.over(BuffMemoryLimits.review("- [a](a.md) — a", limits))).toEqual({})
})

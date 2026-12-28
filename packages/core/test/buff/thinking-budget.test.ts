import { describe, expect, test } from "bun:test"
import { AIError, InvalidRequestError, LLMEvent, RateLimitError } from "@opencode/ai"
import { BuffThinkingBudget } from "@opencode/core/buff/thinking-budget"
import { Effect, Exit, Stream } from "effect"
import { it } from "../lib/effect"

const thinking = (id: string, ...parts: string[]) => [
  LLMEvent.reasoningStart({ id }),
  ...parts.map((text) => LLMEvent.reasoningDelta({ id, text })),
]
const ended = (id: string) => LLMEvent.reasoningEnd({ id })
const answer = (text: string) => [
  LLMEvent.textStart({ id: "t" }),
  LLMEvent.textDelta({ id: "t", text }),
  LLMEvent.textEnd({ id: "t" }),
]
const finish = [
  LLMEvent.stepFinish({ index: 0, reason: { normalized: "stop" } }),
  LLMEvent.finish({ reason: { normalized: "stop" } }),
]
const long = (tokens: number) => "x".repeat(tokens * BuffThinkingBudget.CHARS_PER_TOKEN)
const refused = new AIError({ reason: new InvalidRequestError({ message: "reasoning_effort: none is not supported" }) })

/** Runs the wrapper over scripted rounds and tells what was asked and what came out. */
const run = (tokens: number, ...rounds: Array<Stream.Stream<LLMEvent, AIError> | readonly LLMEvent[]>) => {
  const opened: Array<{ close?: string; thoughts: string }> = []
  const closed: number[] = []
  const stream = BuffThinkingBudget.limited(tokens, (close, thoughts) => {
    const round = opened.length
    opened.push({ ...(close ? { close } : {}), thoughts })
    const events = rounds[round] ?? []
    return (Stream.isStream(events) ? events : Stream.fromIterable(events)).pipe(
      Stream.ensuring(Effect.sync(() => closed.push(round))),
    )
  })
  return { stream, opened, closed }
}

describe("BuffThinkingBudget.limited", () => {
  it.effect("a step within the budget goes through untouched, in one request", () =>
    Effect.gen(function* () {
      const events = [...thinking("r", long(4)), ended("r"), ...answer("done"), ...finish]
      const { stream, opened } = run(10, events)
      expect(Array.from(yield* Stream.runCollect(stream))).toEqual(events)
      expect(opened).toEqual([{ thoughts: "" }])
    }),
  )

  it.effect("over the budget: the request is stopped and closed at the low level with its own thoughts", () =>
    Effect.gen(function* () {
      const first = [...thinking("r", long(6), long(6)), LLMEvent.reasoningDelta({ id: "r", text: "never read" })]
      const second = [...thinking("r", "short"), ended("r"), ...answer("done"), ...finish]
      const { stream, opened, closed } = run(10, first, second)
      expect(Array.from(yield* Stream.runCollect(stream))).toEqual([
        ...thinking("r", long(6), long(6)),
        ended("r"),
        ...second,
      ])
      expect(opened).toEqual([{ thoughts: "" }, { close: "low", thoughts: long(12) }])
      // The stopped request is let go before the next one is made — nothing keeps billing behind it.
      expect(closed).toEqual([0, 1])
    }),
  )

  it.effect("over the budget twice: the last request thinks no more and carries all the thoughts", () =>
    Effect.gen(function* () {
      const last = [...answer("done"), ...finish]
      const { stream, opened } = run(10, thinking("a", long(11)), thinking("b", long(12)), last)
      expect(Array.from(yield* Stream.runCollect(stream))).toEqual([
        ...thinking("a", long(11)),
        ended("a"),
        ...thinking("b", long(12)),
        ended("b"),
        ...last,
      ])
      expect(opened).toEqual([
        { thoughts: "" },
        { close: "low", thoughts: long(11) },
        { close: "none", thoughts: `${long(11)}\n\n${long(12)}` },
      ])
    }),
  )

  it.effect("a model that keeps thinking in the last request is not cut again", () =>
    Effect.gen(function* () {
      const last = [...thinking("c", long(50)), ended("c"), ...answer("done"), ...finish]
      const { stream, opened } = run(10, thinking("a", long(11)), thinking("b", long(11)), last)
      expect(Array.from(yield* Stream.runCollect(stream)).slice(-last.length)).toEqual(last)
      expect(opened).toHaveLength(3)
    }),
  )

  for (const [name, started] of [
    ["text", answer("Here")],
    ["a tool call", [LLMEvent.toolInputStart({ id: "c", name: "read" })]],
  ] as const)
    it.effect(`never stops a step that has started ${name}`, () =>
      Effect.gen(function* () {
        const events = [...thinking("r", long(5)), ended("r"), ...started, ...thinking("s", long(50)), ended("s"), ...finish]
        const { stream, opened } = run(10, events)
        expect(Array.from(yield* Stream.runCollect(stream))).toEqual(events)
        expect(opened).toHaveLength(1)
      }),
    )

  it.effect("a provider that cannot switch thinking off closes at the low level, without a third cut", () =>
    Effect.gen(function* () {
      const last = [...thinking("d", long(20)), ended("d"), ...answer("done"), ...finish]
      const { stream, opened } = run(10, thinking("a", long(11)), thinking("b", long(11)), Stream.fail(refused), last)
      expect(Array.from(yield* Stream.runCollect(stream)).slice(-last.length)).toEqual(last)
      expect(opened.map((item) => item.close)).toEqual([undefined, "low", "none", "low"])
    }),
  )

  it.effect("any other failure is the step's own, for the usual retry", () =>
    Effect.gen(function* () {
      const busy = new AIError({ reason: new RateLimitError({ message: "busy" }) })
      const { stream, opened } = run(10, thinking("a", long(11)), thinking("b", long(11)), Stream.fail(busy))
      expect(yield* Stream.runCollect(stream).pipe(Effect.exit)).toEqual(Exit.fail(busy))
      expect(opened).toHaveLength(3)
    }),
  )
})

describe("BuffThinkingBudget.tokens", () => {
  const cloud = { levels: { low: 16_000, medium: 32_000, high: 0 }, defaults: { "gw/fast": "low", "gw/strong": "high" } }
  const at = (id: string, variant?: string) => ({ providerID: "gw", id, ...(variant ? { variant } : {}) })

  test("each level has its own budget; zero and a level not named mean none", () => {
    expect(BuffThinkingBudget.tokens([cloud], at("fast", "low"))).toBe(16_000)
    expect(BuffThinkingBudget.tokens([cloud], at("fast", "medium"))).toBe(32_000)
    expect(BuffThinkingBudget.tokens([cloud], at("fast", "high"))).toBe(0)
    expect(BuffThinkingBudget.tokens([cloud], at("fast", "max"))).toBe(0)
  })

  test("a model that runs at its own default takes the budget of the level named for it", () => {
    expect(BuffThinkingBudget.tokens([cloud], at("fast"))).toBe(16_000)
    expect(BuffThinkingBudget.tokens([cloud], at("fast", "default"))).toBe(16_000)
    expect(BuffThinkingBudget.tokens([cloud], at("strong"))).toBe(0)
    expect(BuffThinkingBudget.tokens([cloud], at("other"))).toBe(0)
  })

  test("off without the setting; a later config overrides one level and keeps the rest", () => {
    expect(BuffThinkingBudget.tokens([], at("fast", "low"))).toBe(0)
    expect(BuffThinkingBudget.tokens([cloud, undefined, { levels: { low: 500 } }], at("fast", "low"))).toBe(500)
    expect(BuffThinkingBudget.tokens([cloud, { levels: { low: 500 } }], at("fast", "medium"))).toBe(32_000)
  })
})

test("the note carries the thoughts exactly as they were", () => {
  const thoughts = "price is $& or $1, {{thoughts}}"
  expect(BuffThinkingBudget.note(thoughts)).toContain(`<thoughts>\n${thoughts}\n</thoughts>`)
})

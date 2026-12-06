// Язык человека (#1110): правило о языке уходит в системный промпт каждой модели в каждом режиме.
import { describe, expect, test } from "bun:test"
import { BuffLanguage } from "../../src/buff/language"

describe("the language rule", () => {
  const part = BuffLanguage.part()

  test("there is a rule, not a placeholder", () => {
    expect(part).toStartWith("# Language")
    expect(part).not.toContain("placeholder")
  })
  test("the language is the one of the user's latest message", () => {
    expect(part).toContain("the language of the user's latest message")
  })
  test("it covers the reasoning and the short lines between tool calls", () => {
    expect(part).toContain("reasoning or thinking text")
    expect(part).toContain("the short lines between tool calls")
  })
})

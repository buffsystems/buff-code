// Шаблоны текстов для модели (#1137): подстановка параметров и файл с несколькими текстами.
import { expect, test } from "bun:test"
import { Template } from "../../src/util/template"

test("parameters are substituted in one pass; an unknown one stays as written", () => {
  expect(Template.fill("{{a}} and {{b}}, {{a}}", { a: "{{b}}", b: "two" })).toBe("{{b}} and two, {{b}}")
  expect(Template.fill("{{missing}}")).toBe("{{missing}}")
})

test("a file of several texts: each runs to the next heading, blank edges dropped, inner lines kept", () => {
  const all = Template.sections("ignored\n=== one ===\n\nfirst\n\nsecond {{x}}\n\n=== two-b ===\nlast\n")
  expect(all).toEqual({ one: "first\n\nsecond {{x}}", "two-b": "last" })
  expect(Template.section(all, "one")({ x: "!" })).toBe("first\n\nsecond !")
  expect(() => Template.section(all, "three")).toThrow("No template section: three")
})

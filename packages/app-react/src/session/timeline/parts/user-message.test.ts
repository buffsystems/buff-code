// #1002: the person's message reads as Markdown; their own line breaks stay.
import { expect, test } from "bun:test"
import { createMarkdownParser } from "@opencode/ui/context/marked-parser"
import { typedMath, withBreaks } from "./user-message"

test("a single break becomes a hard one; paragraphs and code fences stay as written", () => {
  expect(withBreaks("**Проверь:**\n1. Воронка\n2. Цены\n\nИтог")).toBe("**Проверь:**  \n1. Воронка  \n2. Цены\n\nИтог")
  expect(withBreaks("Код:\n```js\nlet a\nlet b\n```\nдальше")).toBe("Код:\n```js\nlet a\nlet b\n```\nдальше")
})

// autonomous-dev/cloud-front#1038: formulas are for answers — the person's own LaTeX is shown as typed.
const parser = createMarkdownParser((code, language) => `<pre data-language="${language}">${code}</pre>`)
const typed = "Реши \\(x_1\\) и $y*z*w$:\n\n\\[ \\binom{15}{3} = 455 \\]\n\n$$\nx_1+x_2 \\le 5\n$$"

test("the person's message draws no formula and keeps every delimiter as typed", async () => {
  const html = await parser.parse(withBreaks(typedMath(typed)))
  expect(html).not.toMatch(/katex|data-math|<em>/)
  const shown = html
    .replace(/<br>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
  for (const source of ["\\(x_1\\)", "$y*z*w$", "\\[ \\binom{15}{3} = 455 \\]", "$$\nx_1+x_2 \\le 5\n$$"])
    expect(shown).toContain(source)
  // The same text as an answer is drawn.
  expect((await parser.parse(typed)).match(/class="katex"/g)).toHaveLength(4)
})

test("a formula left open is typed text too; prices, code and the rest of Markdown are untouched", async () => {
  expect(await parser.parse(typedMath("так \\(x_1 +"))).toBe("<p>так \\(x_1 +</p>\n")
  expect(await parser.parse(typedMath("\\[\nx_1 +"))).not.toMatch(/data-math/)
  for (const text of [
    "It costs $5 and $10 in $HOME",
    "**важно** и `$x$`",
    "```sh\necho \\(a\\) $b$\n```",
    "см. \\[1\\]",
  ])
    expect(typedMath(text)).toBe(text)
})

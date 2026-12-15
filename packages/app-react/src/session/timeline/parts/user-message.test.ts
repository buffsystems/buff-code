// #1002: the person's message reads as Markdown; their own line breaks stay.
import { expect, test } from "bun:test"
import { createMarkdownParser } from "@opencode/ui/context/marked-parser"
import { BuffComposerParts } from "@opencode/schema/buff-composer-parts"
import { inlineText, markName, markReferences, typedMath, withBreaks } from "./user-message"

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

// #1146: an attachment's mark in a sent message is found by the file's mention or the path's reference.
test("marks are placed by the files' mentions and the path references' marks", () => {
  const text = "Сравни [Картинка 1] и [Файл 2: big.zip], [Текст 3: 3 строки]; @a.ts"
  const image = {
    data: "",
    mime: "image/png",
    source: { type: "uri" as const, uri: "data:image/png;base64,AAA" },
    mention: { start: 7, end: 19, text: "[Картинка 1]" },
  }
  const mentioned = {
    data: "",
    mime: "text/plain",
    source: { type: "uri" as const, uri: "file:///a.ts" },
    mention: { start: 61, end: 66, text: "@a.ts" },
  }
  const found = markReferences(text, [image, mentioned], [
    { name: "big.zip", mime: "application/zip", path: "/tmp/big.zip", mark: "[Файл 2: big.zip]" },
  ])
  expect(found.map((item) => [item.start, item.end, item.mark.n, item.file === image])).toEqual([
    [7, 19, 1, true],
    [22, 39, 2, false],
  ])
  expect(markName(found[0]!.mark)).toBe("Картинка")
  expect(markName(found[1]!.mark)).toBe("big.zip")
  expect(markName(BuffComposerParts.findMarks(text)[2]!)).toBe("Текст · 3 строки")
})

test("a text file sent inline is read back from its data URL", () => {
  const data = `data:text/plain;base64,${btoa(String.fromCharCode(...new TextEncoder().encode("строка")))}`
  expect(inlineText(data)).toBe("строка")
  expect(inlineText("file:///a.txt")).toBeUndefined()
})

import { expect, test } from "bun:test"
import { createMarkdownParser } from "./marked-parser"
import { parseSmallMarkdown } from "./marked-base"

const parser = createMarkdownParser((code, language) => `<pre data-language="${language}">${code}</pre>`)

test("renders links with application attributes", async () => {
  expect(await parser.parse("[OpenCode](https://opencode.ai)")).toBe(
    '<p><a href="https://opencode.ai" class="external-link" target="_blank" rel="noopener noreferrer">OpenCode</a></p>\n',
  )
})

test("renders inline and block math", async () => {
  expect(await parser.parse("\\(x^2\\)")).toContain('<span class="katex">')
  expect(await parser.parse("$$\nx^2\n$$\n")).toContain('<span class="katex-display">')
})

// Buff (autonomous-dev/cloud-front#1029).
test("reads every LaTeX delimiter", async () => {
  expect(await parser.parse("\\[ x \\le 5 \\]")).toContain('<div data-math="\\[ x \\le 5 \\]" data-math-display="">')
  expect(await parser.parse("\\[\nx \\le 5.\n\\]")).toContain('<span class="katex-display">')
  expect(await parser.parse("$$x^2$$")).toContain('<span class="katex-display">')
  expect(await parser.parse("a $x^2$ b")).toMatch(/^<p>a <span data-math="\$x\^2\$"><span class="katex">/)
  const inside = await parser.parse("so \\[ a \\] then")
  expect(inside).toMatch(/^<p>so <span data-math="\\\[ a \\\]" data-math-display="">/)
  expect(inside).not.toContain("<div")
})

test("a delimiter right after a paragraph's first character does not split the paragraph", async () => {
  expect(await parser.parse("(\\[ a \\])")).toMatch(
    /^<p>\(<span data-math="\\\[ a \\\]" data-math-display="">.*\)<\/p>\n$/s,
  )
  expect(await parser.parse("\\\\[\nx")).toBe("<p>\\[\nx</p>\n")
  expect(await parser.parse("text\n\\[\na\n\\]")).toMatch(/^<p>text<\/p>\n<div data-math/)
})

test("keeps the lines of a formula from Markdown", async () => {
  const html = await parser.parse("\\[\na\n- b\n# c\n\\]\n\nnext $a_1*b*c_2$")
  expect(html).not.toMatch(/<ul>|<h1|<em>/)
  expect(html).toContain("<p>next ")
})

test.each(["It costs $5 and $10", "echo $HOME/$USER and $PATH", "5$ and 10$", "${A}:${B}"])(
  "leaves the dollar sign of ordinary text alone: %s",
  async (text) => {
    expect(await parser.parse(text)).toBe(`<p>${text}</p>\n`)
  },
)

test("keeps code and escaped reference brackets as they are", async () => {
  expect(await parser.parse("`$x$` and \\[1\\]")).toBe("<p><code>$x$</code> and [1]</p>\n")
})

test("shows a formula KaTeX cannot read as its whole source", async () => {
  expect(await parser.parse("bad \\(\\frac{a}{\\) ok")).toBe(
    '<p>bad <span data-math="\\(\\frac{a}{\\)" data-math-source="">\\(\\frac{a}{\\)</span> ok</p>\n',
  )
  expect(await parser.parse("bad \\(\\frac{a}{\\) ok")).not.toContain("katex")
})

test("shows a formula still being written as its source", async () => {
  expect(await parser.parse("so:\n\n\\[\nx_1 + *")).toBe(
    '<p>so:</p>\n<div data-math="\\[\nx_1 + *" data-math-display="" data-math-source="">\\[\nx_1 + *</div>\n',
  )
  expect(await parser.parse("let \\(x_1 *a* +")).toBe(
    '<p>let <span data-math="\\(x_1 *a* +" data-math-source="">\\(x_1 *a* +</span></p>\n',
  )
})

test("uses the configured code highlighter", async () => {
  expect(await parser.parse("```ts\nconst value = 1\n```\n")).toBe('<pre data-language="ts">const value = 1</pre>\n')
})

test.each(["```", "~~~"])("recognizes an empty %s fence at EOF", async (fence) => {
  expect(await parser.parse(`foo\n${fence}`)).toBe('<p>foo</p>\n<pre data-language=""></pre>\n')
})

test("preserves emphasis when rejecting an outer reference link", async () => {
  expect(await parser.parse("[foo *bar [baz](/url) qux*][ref]\n\n[ref]: /uri")).toBe(
    '<p>[foo <em>bar <a href="/url" class="external-link" target="_blank" rel="noopener noreferrer">baz</a> qux</em>]<a href="/uri" class="external-link" target="_blank" rel="noopener noreferrer">ref</a></p>\n',
  )
})

test.each([
  "Plain text with **bold**, *emphasis*, ~~deleted~~, and `inline code`.",
  "## Heading\n\n> Quote\n\n- [x] Done\n- Nested\n  - item",
  "| A | B |\n| --- | ---: |\n| one | two |",
  '[link](https://example.com "Title") and <https://example.com>',
  "[reference][key]\n\n[key]: https://example.com",
  "[foo *bar [baz](/url) qux*][ref]\n\n[ref]: /uri",
  '<img src="image.png" onerror="alert(1)"><script>alert(2)</script>',
  "hello\r\n\r\nworld",
  "It costs $5 and $10 in $HOME",
])("small Markdown uses the same rendering rules: %s", async (text) => {
  expect(parseSmallMarkdown(text)).toBe(await parser.parse(text))
})

test.each([
  "```ts\nconst answer = 42\n```",
  "~~~\ncode\n~~~",
  "    indented code",
  "> ```ts\n> const nested = true\n> ```",
  "- item\n\n      nested code",
  "foo\n```",
  "\\(x^2\\)",
  "$$\nx^2\n$$\n",
  "\\[x^2\\]",
  "so $x^2$ is",
  "a".repeat(1025),
])("leaves code, math, and large Markdown to the worker: %s", (text) => {
  expect(parseSmallMarkdown(text)).toBeUndefined()
})

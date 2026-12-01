// Formulas in a text (Buff, autonomous-dev/cloud-front#1029): the same table of cases as the design
// system's `test/math.test.ts` — the window agrees with the web chat and the phone on what a formula is.
import { describe, expect, it, test } from "bun:test"
import { mathAt, mathBlockAt, openMathAt, openMathFrom, splitMath } from "./math-delimiters"

/** The formulas of a line as `tex` (a display one marked), `null` when there is none. */
const formulas = (text: string): string[] | null => {
  const found = splitMath(text).flatMap((p) => (p.kind === "math" ? [p.display ? `[${p.tex}]` : p.tex] : []))
  return found.length ? found : null
}

describe("the dollar sign", () => {
  // text → its formulas; null — all of it stays text.
  const cases: [string, string[] | null][] = [
    // Formulas.
    ["$x$", ["x"]],
    ["Пусть $x_1+x_2=12$, тогда", ["x_1+x_2=12"]],
    ["$a$ and $b$", ["a", "b"]],
    ["($n$)", ["n"]],
    ["$x$-axis and $y$.", ["x", "y"]],
    ["$\\frac{a}{b}$", ["\\frac{a}{b}"]],
    ["$5$", ["5"]],
    ["$a \\$ b$", ["a \\$ b"]],
    ["$$x^2$$", ["[x^2]"]],
    ["Итог: $$\\binom{15}{3}=455$$ шаров", ["[\\binom{15}{3}=455]"]],
    // Prices.
    ["$5", null],
    ["It costs $5 and $10", null],
    ["$5 and $10", null],
    ["$5, $6 or $7.", null],
    ["from $5 to $10 a month", null],
    ["$5-$10", null],
    ["($5) or ($6)", null],
    ["5$ и 10$", null],
    ["100$", null],
    // Shell.
    ["$HOME", null],
    ["echo $HOME and $PATH", null],
    ["$HOME/$USER", null],
    ["PATH=$HOME/bin:$PATH", null],
    ['"$A$B"', null],
    ["${HOME}/bin:${PATH}", null],
    ["cp $SRC $DST", null],
    ["x=$(ls) y=$(pwd)", null],
    ["a$b$c", null],
    // The rules one by one.
    ["$ x$", null], // a space after the opening sign
    ["$x $", null], // a space before the closing sign
    ["$x$5", null], // a digit after the closing sign
    ["$x$y", null], // a letter after the closing sign
    ["\\$x$", null], // an escaped sign
    ["$x\ny$", null], // a line break inside
    ["$$", null],
    ["$$ $$", null],
    ["$$$", null],
  ]
  it.each(cases)("%j", (text, expected) => {
    expect(formulas(text)).toEqual(expected)
  })

  it("a price and a formula in one line: only the formula", () => {
    expect(formulas("between $5 and $10, say $x$")).toEqual(["x"])
    expect(formulas("`$a$` costs $5, and $b$")).toEqual(["b"])
  })
})

describe("the backslash delimiters", () => {
  const cases: [string, string[] | null][] = [
    ["\\(x_1+\\dots+x_4=12\\)", ["x_1+\\dots+x_4=12"]],
    ["\\[ x \\le 5. \\]", ["[x \\le 5.]"]],
    ["\\[\nx_1+x_2 \\le 5.\n\\]", ["[x_1+x_2 \\le 5.]"]],
    ["a \\(f(x)\\) b \\(g(y)\\)", ["f(x)", "g(y)"]],
    ["\\(a\nb\\)", ["a\nb"]],
    [
      "\\[ \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} \\]",
      ["[\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}]"],
    ],
    // Not formulas.
    ["\\(x", null],
    ["\\[x", null],
    ["\\(\\)", null],
    ["\\( \\)", null],
    ["\\(a\n\nb\\)", null], // a blank line: two paragraphs
    ["\\\\(x\\\\)", null], // an escaped backslash, then a bracket
    ["\\\\[2pt]", null],
    ["Источник \\[1\\] и \\[2, 3\\]", null], // escaped brackets of a reference
    ["\\[x\\)", null],
  ]
  it.each(cases)("%j", (text, expected) => {
    expect(formulas(text)).toEqual(expected)
  })

  it("`\\\\]` inside is a line break and a bracket, not the end", () => {
    expect(formulas("\\[ a \\\\] b \\]")).toEqual(["[a \\\\] b]"])
  })
})

describe("code is never a formula", () => {
  it("a code span keeps its dollars and brackets", () => {
    expect(formulas("`$x$` and `\\(y\\)`")).toBeNull()
    expect(formulas("``a ` $x$ b``")).toBeNull()
    expect(formulas("`$x$` then $y$")).toEqual(["y"])
  })
  it("an unclosed backtick is text", () => {
    expect(formulas("a ` b $x$")).toEqual(["x"])
  })
})

describe("splitMath", () => {
  it("keeps the text around, and each formula with its source", () => {
    expect(splitMath("Если \\(n=4\\), то $k$.")).toEqual([
      { kind: "text", text: "Если " },
      { kind: "math", tex: "n=4", display: false, source: "\\(n=4\\)" },
      { kind: "text", text: ", то " },
      { kind: "math", tex: "k", display: false, source: "$k$" },
      { kind: "text", text: "." },
    ])
    expect(splitMath("plain")).toEqual([{ kind: "text", text: "plain" }])
    expect(splitMath("")).toEqual([])
  })
  it("the source put back together is the text", () => {
    const text = "a $x$ b \\[y\\] `c $d$` $5 \\(z\\)"
    expect(
      splitMath(text)
        .map((p) => (p.kind === "math" ? p.source : p.text))
        .join(""),
    ).toBe(text)
  })
})

describe("mathAt", () => {
  it("reads the formula that starts here, within the given end", () => {
    expect(mathAt("a \\(x\\) b", 2)).toEqual({ end: 7, tex: "x", display: false })
    expect(mathAt("a \\(x\\) b", 0)).toBeNull()
    expect(mathAt("\\(x\\)", 0, 4)).toBeNull()
  })
})

describe("a formula on its own lines", () => {
  const at = (text: string, i = 0) => {
    const lines = text.split("\n")
    return mathBlockAt((n) => lines[n], i)
  }
  it("runs from its opening line to its closing one", () => {
    expect(at("\\[\nx_1+x_2+\\dots \\le 5.\n\\]\nдальше")).toEqual({
      next: 3,
      tex: "x_1+x_2+\\dots \\le 5.",
      source: "\\[\nx_1+x_2+\\dots \\le 5.\n\\]",
    })
    expect(at("$$\n\\binom{15}{3}\n$$")).toEqual({
      next: 3,
      tex: "\\binom{15}{3}",
      source: "$$\n\\binom{15}{3}\n$$",
    })
    expect(at("  \\[ a \\]  ")).toEqual({ next: 1, tex: "a", source: "\\[ a \\]" })
  })
  it("keeps lines that look like a list or a heading inside", () => {
    expect(at("\\[\na\n- b\n+ c\n# d\n\\]")?.tex).toBe("a\n- b\n+ c\n# d")
  })
  it("is not one when text follows its end, when a blank line cuts it, or for a reference", () => {
    expect(at("\\[ a \\] и далее")).toBeNull()
    expect(at("\\[\na\n\nb\n\\]")).toBeNull()
    expect(at("\\[1\\]")).toBeNull()
    expect(at("текст \\[ a \\]")).toBeNull()
    expect(at("$5 and $10")).toBeNull()
  })
  it("still being written — runs to the end of the text, marked open", () => {
    expect(at("\\[\nx_1+x_2")).toEqual({
      next: 2,
      tex: "x_1+x_2",
      source: "\\[\nx_1+x_2",
      open: true,
    })
    expect(at("\\[\nx_1+x_2\n\n")).toEqual({
      next: 4,
      tex: "x_1+x_2",
      source: "\\[\nx_1+x_2",
      open: true,
    })
    expect(at("$$\\frac{a}{")).toEqual({
      next: 1,
      tex: "\\frac{a}{",
      source: "$$\\frac{a}{",
      open: true,
    })
  })
})

test("a formula on its own lines ends where its list item or quote does", () => {
  const lines: (string | null)[] = ["\\[", "x", null, "дальше"]
  expect(mathBlockAt((n) => lines[n], 0)).toBeNull()
  expect(mathBlockAt((n) => ["$$", "x", "", null][n], 0)).toBeNull()
})

test("an opening bracket with no end: the rest is a formula still being written", () => {
  expect(openMathAt("a \\(x_1 + ", 2)).toBe(true)
  expect(openMathAt("a \\[x_1 + ", 2)).toBe(true)
  expect(openMathAt("a \\(x\\) b", 2)).toBe(false)
  expect(openMathAt("\\[1\\]", 0)).toBe(false)
  expect(openMathAt("$x", 0)).toBe(false)
  expect(openMathAt("\\{x", 0)).toBe(false)
})

test("where a formula still being written starts", () => {
  expect(openMathFrom("a \\(x\\) b \\[\ny_1 *")).toBe(10)
  expect(openMathFrom("a \\(x_1 *")).toBe(2)
  expect(openMathFrom("text\n$$\nx_1")).toBe(5)
  expect(openMathFrom("a \\(x\\) $y$ $$z$$")).toBe(-1)
  expect(openMathFrom("$5 and $10 `\\(`")).toBe(-1)
  expect(openMathFrom("costs $$x")).toBe(-1)
})

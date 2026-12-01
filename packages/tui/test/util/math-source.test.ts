import { expect, test } from "bun:test"
import { consoleMath } from "../../src/util/math-source"

// Buff (autonomous-dev/cloud-front#1029).
test("a formula set apart becomes a latex block, one inside a line its source in code", () => {
  expect(consoleMath("Число \\(x_1+\\dots+x_4=12\\):\n\\[\n\\binom{15}{3}=455.\n\\]\nИтог $n$.")).toBe(
    "Число `\\(x_1+\\dots+x_4=12\\)`:\n\n```latex\n\\binom{15}{3}=455.\n```\n\nИтог `$n$`.",
  )
  expect(consoleMath("so $$a \\le b$$ then")).toBe("so \n\n```latex\na \\le b\n```\n\n then")
})

test.each(["It costs $5 and $10", "echo $HOME/$USER", "plain text", "ref \\[1\\] and a\\_b", "`$x$` stays code"])(
  "ordinary text is left as it is: %s",
  (text) => {
    expect(consoleMath(text)).toBe(text)
  },
)

test("fenced code is never touched, closed or still open", () => {
  const fenced = "```sh\necho $a$ \\[ b \\]\n```"
  expect(consoleMath(`${fenced}\nand $x$`)).toBe(`${fenced}\nand \`$x$\``)
  expect(consoleMath("```\n$a$ \\(b\\)")).toBe("```\n$a$ \\(b\\)")
})

test("the lines of a formula are not Markdown", () => {
  expect(consoleMath("\\[\na\n- b\n# c\n\\]")).toBe("\n```latex\na\n- b\n# c\n```\n")
})

test("a formula still being written keeps its source", () => {
  expect(consoleMath("so:\n\n\\[\nx_1 + *")).toBe("so:\n\n\n\n```latex\nx_1 + *")
  expect(consoleMath("let \\(x_1 *a* +")).toBe("let `\\(x_1 *a* +`")
  expect(consoleMath("so:\n\n\\[")).toBe("so:\n\n`\\[`")
})

test("a formula with a backtick is still whole", () => {
  expect(consoleMath("$a`b$")).toBe("``$a`b$``")
})

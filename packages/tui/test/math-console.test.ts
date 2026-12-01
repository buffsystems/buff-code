import { afterEach, expect, test } from "bun:test"
import { MarkdownRenderable, SyntaxStyle, createMarkdownCodeBlockRenderer } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { createLatexCodeBlockRenderer } from "@opencode/latex/markdown"
import { consoleMath } from "../src/util/math-source"

// Buff (autonomous-dev/cloud-front#1029): an answer with formulas as the console shows it.
const answer = String.raw`Solutions of \(x_1+\dots+x_4=12\):

\[
\binom{15}{3}=455, \qquad 0 \le x_1 \le 5.
\]

Share $\frac{1}{455}$, a broken one \(\frac{a}{\), entry from $5 and $10 in $HOME.`

const renderers: Awaited<ReturnType<typeof createTestRenderer>>["renderer"][] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => renderer.destroy())
})

async function frame(content: string) {
  const output = await createTestRenderer({ width: 76, height: 16, remote: true, useThread: false })
  renderers.push(output.renderer)
  const latex = createLatexCodeBlockRenderer(output.renderer, () => ({ text: "#abcdef", subdued: "#667788" }))
  output.renderer.root.add(
    new MarkdownRenderable(output.renderer, {
      content,
      syntaxStyle: SyntaxStyle.fromStyles({ default: { fg: "#ffffff" } }),
      streaming: true,
      conceal: true,
      internalBlockMode: "top-level",
      renderNode: createMarkdownCodeBlockRenderer({ latex, math: latex }),
    }),
  )
  await output.renderOnce()
  await output.renderOnce()
  return output.captureCharFrame()
}

test("Markdown alone eats the backslashes of a formula", async () => {
  const shown = await frame(answer)
  expect(shown).toContain("(x_1+\\dots+x_4=12)")
  expect(shown).not.toContain("\\(x_1")
})

test("the console keeps every formula whole and leaves prices alone", async () => {
  const shown = await frame(consoleMath(answer))
  if (process.env.BUFF_FRAME_OUT) await Bun.write(process.env.BUFF_FRAME_OUT, shown)
  expect(shown).toContain("\\(x_1+\\dots+x_4=12\\)")
  expect(shown).toContain("$\\frac{1}{455}$")
  expect(shown).toContain("\\(\\frac{a}{\\)")
  expect(shown.replace(/\s+/g, " ")).toContain("from $5 and $10 in $HOME.")
  // The formula set apart is drawn in characters by the console's LaTeX renderer.
  expect(shown).toContain("455")
  expect(shown).toContain("≤")
  expect(shown).not.toMatch(/^\s*\[\s*$/m)
})

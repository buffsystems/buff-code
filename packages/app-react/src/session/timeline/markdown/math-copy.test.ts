import { expect, test } from "bun:test"
import { selectedMathSource } from "./math-copy"

// Buff (autonomous-dev/cloud-front#1029).
function page() {
  const root = document.createElement("div")
  root.innerHTML =
    '<p>before <span data-math="\\(a_1\\)"><span class="katex">a1a_1a1</span></span> after</p>\n' +
    '<div data-math="$$c$$" data-math-display=""><span class="katex-display">ccc</span></div>\n<p>end</p>'
  document.body.append(root)
  return root
}

test("a copy takes each formula of the selection as its LaTeX", () => {
  const root = page()
  document.getSelection()!.selectAllChildren(root)
  expect(selectedMathSource(root)?.replace(/\s+/g, " ").trim()).toBe("before \\(a_1\\) after $$c$$ end")
  root.remove()
})

test("a selection inside a formula takes it whole; one without a formula is left to the browser", () => {
  const root = page()
  const selection = document.getSelection()!
  const glyphs = root.querySelector(".katex")!.firstChild!
  const range = document.createRange()
  range.setStart(glyphs, 1)
  range.setEnd(glyphs, 3)
  selection.removeAllRanges()
  selection.addRange(range)
  expect(selectedMathSource(root)).toBe("\\(a_1\\)")
  selection.selectAllChildren(root.querySelector("p:last-child")!)
  expect(selectedMathSource(root)).toBeUndefined()
  root.remove()
})

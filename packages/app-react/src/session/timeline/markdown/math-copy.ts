// A copy of a text with formulas (Buff, autonomous-dev/cloud-front#1029) takes each formula as its
// LaTeX source (`data-math`): what the page draws for it is glyphs that paste as noise.

const math = "[data-math]"

const mathOf = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(math) ?? undefined

/** The selected text of `root` with its formulas as their source; undefined — the selection holds none. */
export function selectedMathSource(root: HTMLElement) {
  const doc = root.ownerDocument
  const selection = doc.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0).cloneRange()
  if (![...root.querySelectorAll(math)].some((element) => range.intersectsNode(element))) return
  // A selection that starts or ends inside a formula takes the formula whole.
  const first = mathOf(range.startContainer)
  if (first) range.setStartBefore(first)
  const last = mathOf(range.endContainer)
  if (last) range.setEndAfter(last)
  // Drawn off the page with the text's own classes, so its blocks break lines as they do there.
  const box = doc.createElement("div")
  box.className = root.className
  box.dataset.component = "markdown"
  box.style.cssText = "position:fixed;left:-99999px;top:0;width:60rem;pointer-events:none"
  box.append(range.cloneContents())
  // The element stays, so a formula set apart keeps lines of its own in the copy.
  for (const element of box.querySelectorAll<HTMLElement>(math)) element.textContent = element.dataset.math ?? ""
  for (const button of box.querySelectorAll('[data-slot="markdown-copy-button"]')) button.remove()
  doc.body.append(box)
  const text = box.innerText ?? box.textContent ?? ""
  box.remove()
  return text
}

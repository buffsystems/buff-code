import katex from "katex"
import markedShiki from "marked-shiki"
import { createMarkdownBase } from "./marked-base"
import { createMathExtension, type MathToken } from "./marked-math"

export function createMarkdownParser(highlight: (code: string, language: string) => string | Promise<string>) {
  return createMarkdownBase().use(katexExtension, markedShiki({ highlight }))
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

// Buff (#1029): every LaTeX delimiter, not only `\\( … \\)` and a `$$` pair on lines of their own. A
// formula KaTeX cannot read, or one still being written, is its whole source in the code face —
// never KaTeX's red fragments. `data-math` carries the source for a copy of the text.
const katexExtension = createMathExtension((token) => {
  const tag = token.block ? "div" : "span"
  const drawn = token.open ? undefined : renderKatex(token)
  const state = drawn === undefined ? ' data-math-source=""' : ""
  const display = token.displayMode ? ' data-math-display=""' : ""
  return `<${tag} data-math="${escapeHtml(token.source)}"${display}${state}>${drawn ?? escapeHtml(token.source)}</${tag}>${token.block ? "\n" : ""}`
})

function renderKatex(token: MathToken) {
  try {
    return katex.renderToString(token.text, {
      displayMode: token.displayMode,
      throwOnError: true,
      strict: "ignore",
    })
  } catch {
    return undefined
  }
}

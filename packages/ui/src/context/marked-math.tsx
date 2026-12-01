// Formulas in Markdown (Buff, autonomous-dev/cloud-front#1029): marked's two tokenizers over the
// shared delimiter rules, tried before marked's own — whose escapes would eat the backslash of
// `\[`. A formula on its own lines keeps them whatever Markdown they resemble; one still being
// written (`open`) is a token too, so its source is shown as it is.
import type { MarkedExtension, Tokens } from "marked"
import { mathAt, mathBlockAt, openMathAt } from "./math-delimiters"

export type MathToken = {
  /** The LaTeX between the delimiters. */
  text: string
  /** The formula as written, delimiters and all. */
  source: string
  displayMode: boolean
  /** It takes lines of its own (a box of the page), not a place inside a paragraph. */
  block: boolean
  /** The text ended before the formula did. */
  open: boolean
}

const opener = /\\[[(]|\$/g

export function createMathExtension(render: (token: MathToken) => string): MarkedExtension {
  const renderer = (token: Tokens.Generic) => render(token as unknown as MathToken)
  return {
    extensions: [
      {
        name: "blockKatex",
        level: "block",
        start(src) {
          // marked hands over the text without its first character: only a line break before the
          // delimiter says it opens a line (#1038 — else `x\\[…` was cut after its first character).
          const index = src.search(/\n {0,3}(?:\\\[|\$\$)/)
          return index < 0 ? undefined : index + 1
        },
        tokenizer(src) {
          if (!/^ {0,3}(?:\\\[|\$\$)/.test(src)) return
          const lines = src.split("\n")
          const block = mathBlockAt((index) => lines[index], 0)
          if (!block) return
          const taken = lines.slice(0, block.next).join("\n")
          return {
            type: "blockKatex",
            raw: src.slice(0, Math.min(src.length, taken.length + 1)),
            text: block.tex,
            source: block.source,
            displayMode: true,
            block: true,
            open: block.open === true,
          }
        },
        renderer,
      },
      {
        name: "inlineKatex",
        level: "inline",
        start(src) {
          opener.lastIndex = 0
          const index = opener.exec(src)?.index
          return index === undefined ? undefined : index
        },
        tokenizer(src, tokens) {
          if (src[0] !== "\\" && src[0] !== "$") return
          // The dollar rules look at the character before the sign: the end of what came before.
          const before = tokens.at(-1)?.raw.slice(-1) ?? ""
          const text = before + src
          const span = mathAt(text, before.length)
          if (span)
            return {
              type: "inlineKatex",
              raw: text.slice(before.length, span.end),
              text: span.tex,
              source: text.slice(before.length, span.end),
              displayMode: span.display,
              block: false,
              open: false,
            }
          if (!openMathAt(src, 0)) return
          return {
            type: "inlineKatex",
            raw: src,
            text: src.slice(2),
            source: src,
            displayMode: false,
            block: false,
            open: true,
          }
        },
        renderer,
      },
    ],
  }
}

// Formulas in a text (Buff, autonomous-dev/cloud-front#1029): which of its pieces are LaTeX.
// The same rules as the design system's `shared/math.ts` (the web chat, the phone, the share
// page) — kept in step by the same table of cases in the tests. The delimiters: `\\[ … \\]` and
// `$$ … $$` — a formula on a line of its own; `\\( … \\)` and `$ … $` — one inside a line.
//
// A dollar sign of ordinary text is never a formula: the opening `$` has no letter, digit or `$`
// before it and no space after it; the closing one is the next `$` on the same line, with no space
// before it and no letter, digit, `{` or `(` after it. So `$5 and $10`, `$HOME`, `$HOME/$USER`,
// `${A}:${B}` stay text.

/** A formula found at a place of a text: where it ends, its LaTeX, and whether it stands apart. */
export interface MathSpan {
  end: number
  tex: string
  display: boolean
}

/** A piece of a line: text as it was, or a formula with the source it was written as. */
export type MathPiece = { kind: "text"; text: string } | { kind: "math"; tex: string; display: boolean; source: string }

/** A formula of a whole text by its place in it. */
export interface MathRange extends MathSpan {
  start: number
}

/** A formula that stands on lines of its own. `open` — the text ended before the formula did. */
export interface MathBlock {
  /** The first line after it. */
  next: number
  tex: string
  source: string
  open?: true
}

/** A letter or a digit: a `$` beside one belongs to a word (`a$b`, `$HOME/$USER`, `$x$5`). */
const WORD = /[0-9A-Za-zÀ-ɏͰ-ϿЀ-ӿ]/
/** `\[1\]`, `\[2, 3\]`: the escaped brackets of a reference, not a formula. */
const REFERENCE = /^\s*\d+(\s*[,–-]\s*\d+)*\s*$/

type Close = "\\]" | "\\)" | "$$" | "$"

/** Where the closing delimiter stands, from `from`; -1 — nowhere. `\x` is skipped as a pair. */
function closeOf(text: string, from: number, end: number, close: Close): number {
  for (let i = from; i < end; i += 1) {
    const c = text[i]
    if (c === "\\") {
      if (close[0] === "\\" && text[i + 1] === close[1] && i + 1 < end) return i
      i += 1
    } else if (c === "$" && close[0] === "$") {
      if (close === "$") return i
      if (text[i + 1] === "$" && i + 1 < end) return i
    }
  }
  return -1
}

/** Something inside, and no blank line: a formula never runs over two paragraphs. */
const whole = (tex: string): boolean => tex.trim() !== "" && !/\n[ \t]*\n/.test(tex)

/**
 * The formula that starts at `at`, or null. The caller walks left to right and skips `\x` pairs,
 * so a delimiter it asks about is never an escaped one.
 */
export function mathAt(text: string, at: number, end: number = text.length): MathSpan | null {
  const c = text[at]
  const next = at + 1 < end ? text[at + 1] : ""
  if (c === "\\") {
    if (next !== "[" && next !== "(") return null
    const display = next === "["
    const close = closeOf(text, at + 2, end, display ? "\\]" : "\\)")
    if (close < 0) return null
    const tex = text.slice(at + 2, close)
    if (!whole(tex) || (display && REFERENCE.test(tex))) return null
    return { end: close + 2, tex: tex.trim(), display }
  }
  if (c !== "$") return null
  const before = at > 0 ? text[at - 1]! : ""
  if (before === "$") return null
  if (next === "$") {
    const close = closeOf(text, at + 2, end, "$$")
    if (close < 0) return null
    const tex = text.slice(at + 2, close)
    return whole(tex) ? { end: close + 2, tex: tex.trim(), display: true } : null
  }
  if (WORD.test(before) || next === "" || /\s/.test(next)) return null
  const close = closeOf(text, at + 1, end, "$")
  if (close < 0) return null
  const tex = text.slice(at + 1, close)
  const after = close + 1 < end ? text[close + 1]! : ""
  if (tex.includes("\n") || /\s/.test(text[close - 1]!)) return null
  // `$x$5`, `$A$B`, `${A}:${B}`, `$(a) $(b)`: the second sign opens a word of its own.
  if (WORD.test(after) || after === "{" || after === "(") return null
  return { end: close + 1, tex, display: false }
}

/**
 * `\(` or `\[` at `at` with no end in the text: a formula still being written. Its source is
 * shown as it is — Markdown must not eat its backslashes while the rest arrives.
 */
export function openMathAt(text: string, at: number, end: number = text.length): boolean {
  if (text[at] !== "\\" || at + 1 >= end) return false
  const next = text[at + 1]
  if (next !== "[" && next !== "(") return false
  return closeOf(text, at + 2, end, next === "[" ? "\\]" : "\\)") < 0
}

/** The end of the code span that opens at `at` (a run of backticks), or of the run itself. */
function codeEnd(text: string, at: number, end: number): number {
  let run = at
  while (run < end && text[run] === "`") run += 1
  const marks = text.slice(at, run)
  for (let i = text.indexOf(marks, run); i >= 0 && i < end; i = text.indexOf(marks, i + 1)) {
    // A longer run is not this span's end; a blank line before it — the span never closed.
    if (text[i - 1] === "`" || text[i + marks.length] === "`") continue
    if (/\n[ \t]*\n/.test(text.slice(run, i))) break
    return i + marks.length
  }
  return run
}

/** The formulas of `text[from, to)` in order; code spans are stepped over. */
function scan(text: string, from: number, to: number): MathRange[] {
  const found: MathRange[] = []
  let i = from
  while (i < to) {
    const c = text[i]
    if (c === "`") {
      i = codeEnd(text, i, to)
      continue
    }
    if (c !== "\\" && c !== "$") {
      i += 1
      continue
    }
    const span = mathAt(text, i, to)
    if (span) {
      found.push({ start: i, ...span })
      i = span.end
    } else i += c === "\\" ? 2 : 1
  }
  return found
}

/** A line (or a paragraph) as text and formulas, in order. */
export function splitMath(text: string): MathPiece[] {
  const out: MathPiece[] = []
  let at = 0
  for (const m of scan(text, 0, text.length)) {
    if (m.start > at) out.push({ kind: "text", text: text.slice(at, m.start) })
    out.push({
      kind: "math",
      tex: m.tex,
      display: m.display,
      source: text.slice(m.start, m.end),
    })
    at = m.end
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) })
  return out
}

/**
 * The formula that opens line `i` with `\\[` or `$$` and takes whole lines: up to the line its
 * closing delimiter ends. Lines inside are the formula's, whatever Markdown they resemble. A
 * blank line before the end, or text after it on its line — not such a formula (it may still be
 * one inside its paragraph). No end before the text's own — a formula still being written.
 * `line` gives a line by its number: `undefined` past the text's end, `null` where the lines
 * stop being this block's while the text goes on (the end of a list item, of a quote).
 */
export function mathBlockAt(line: (i: number) => string | null | undefined, i: number): MathBlock | null {
  const first = line(i)?.trim()
  if (first === undefined) return null
  const close: Close | null = first.startsWith("\\[") ? "\\]" : first.startsWith("$$") ? "$$" : null
  if (!close) return null
  let text = first
  for (let j = i; ; j += 1) {
    if (closeOf(text, 2, text.length, close) >= 0) {
      const span = mathAt(text, 0)
      if (!span || text.slice(span.end).trim() !== "") return null
      return { next: j + 1, tex: span.tex, source: text.slice(0, span.end) }
    }
    // Blank lines that run to the text's end are its end.
    let k = j + 1
    while (line(k)?.trim() === "") k += 1
    const next = line(k)
    if (next === undefined) {
      const tex = text.slice(2).trim()
      return tex ? { next: k, tex, source: text, open: true } : null
    }
    if (next === null || k > j + 1) return null
    text += `\n${next.trim()}`
  }
}

/**
 * Where a formula still being written starts: `\\(` or `\\[` with no end, or `$$` opening a line
 * with none. -1 — every formula of the text is whole. What follows it is LaTeX so far, not
 * Markdown to be mended.
 */
export function openMathFrom(text: string): number {
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === "`") {
      i = codeEnd(text, i, text.length)
      continue
    }
    if (c !== "\\" && c !== "$") {
      i += 1
      continue
    }
    const span = mathAt(text, i)
    if (span) {
      i = span.end
      continue
    }
    if (openMathAt(text, i)) return i
    if (c === "$" && text[i + 1] === "$" && text.slice(text.lastIndexOf("\n", i) + 1, i).trim() === "") {
      if (closeOf(text, i + 2, text.length, "$$") < 0) return i
    }
    i += c === "\\" ? 2 : 1
  }
  return -1
}

// Formulas in an answer shown in the console (Buff, autonomous-dev/cloud-front#1029). A terminal
// does not draw LaTeX, and Markdown ate its backslashes: `\[ … \]` came out as «[», the formula's
// text, «]». What a formula is, is decided by the same rules as in the window; here each one is
// rewritten into Markdown that keeps it whole:
//   - one set apart becomes a ```latex block — the console's own LaTeX renderer draws it in
//     characters, or shows its source when it cannot;
//   - one inside a line becomes inline code holding its source, delimiters and all.
// A formula still being written is kept the same way, so nothing flickers while it arrives.
import { mathBlockAt, openMathFrom, splitMath } from "@opencode/ui/context/math-delimiters"

const fenceOpen = /^ {0,3}(`{3,}|~{3,})/

/** Inline code that holds `text` whatever backticks it has. */
function code(text: string) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const marks = "`".repeat(longest + 1)
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : ""
  return `${marks}${pad}${text}${pad}${marks}`
}

const block = (tex: string, closed: boolean) => `\`\`\`latex\n${tex}${closed ? "\n```" : ""}`

/** The formulas of running text (no fenced code in it). */
function prose(text: string, last: boolean) {
  // Only the end of the whole text can hold a formula still being written.
  const open = last ? openMathFrom(text) : -1
  const whole = open < 0 ? text : text.slice(0, open)
  const out = splitMath(whole)
    .map((piece) => {
      if (piece.kind === "text") return piece.text
      // Flattened to one line: inline code spans no paragraph, and a set-apart formula inside a
      // paragraph gets lines of its own.
      return piece.display ? `\n\n${block(piece.tex, true)}\n\n` : code(piece.source.replace(/\s*\n\s*/g, " "))
    })
    .join("")
  if (open < 0) return out
  const rest = text.slice(open)
  const display = rest.startsWith("\\[") || rest.startsWith("$$")
  const body = rest.slice(2).trim()
  if (display) return body ? `${out}\n\n${block(body, false)}` : out + code(rest)
  return out + code(rest.replace(/\s*\n\s*/g, " "))
}

/** `text` with each formula rewritten so that the console's Markdown keeps it whole. */
export function consoleMath(text: string) {
  if (!text.includes("\\") && !text.includes("$")) return text
  const lines = text.split("\n")
  const out: string[] = []
  let run: string[] = []
  const flush = (last: boolean) => {
    if (run.length > 0) out.push(prose(run.join("\n"), last))
    run = []
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const fence = fenceOpen.exec(line)?.[1]
    if (fence) {
      flush(false)
      // The fence runs to its closing line, or to the end of the text.
      const close = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`)
      let end = index + 1
      while (end < lines.length && !close.test(lines[end]!)) end++
      out.push(lines.slice(index, end + 1).join("\n"))
      index = end
      continue
    }
    // A formula on its own lines: taken whole, whatever Markdown its lines resemble.
    const math = mathBlockAt((at) => lines[at], index)
    if (math && !math.open) {
      flush(false)
      out.push(`\n${block(math.tex, true)}\n`)
      index = math.next - 1
      continue
    }
    run.push(line)
  }
  flush(true)
  return out.join("\n")
}

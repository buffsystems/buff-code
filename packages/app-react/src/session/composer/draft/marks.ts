// Attachment marks in the composer (#1146): a picture, a file, a folded paste or a quote stands in
// the text where it was put — «[Картинка 1]» — and the mark and the attachment go together: a new
// attachment puts its mark at the caret, removing it takes the mark out, and a mark deleted from
// the text takes its attachment away. Attachments of older drafts carry no mark and stay as they were.

import { BuffComposerParts } from "@opencode/schema/buff-composer-parts"
import type { BuffI18n } from "@opencode/schema/buff-i18n"
import { isAttachment } from "@opencode/app/react-reuse/composer-prompt-parts"
import type { Prompt } from "@opencode/app/react-reuse/composer-schema"
import type { Attachment } from "./draft"
import { insertText, withOffsets } from "./prompt-edit"

const promptText = (prompt: Prompt) => prompt.map((part) => ("content" in part ? part.content : "")).join("")

function facts(part: Attachment, n: number): BuffComposerParts.MarkFacts {
  if (part.type === "buff-text")
    return { kind: part.kind === "quote" ? "quote" : "text", n, lines: BuffComposerParts.lineCount(part.text) }
  if (part.mime.startsWith("image/")) return { kind: "image", n }
  return { kind: "file", n, name: part.filename }
}

/** The attachment with the lowest free number, its mark put at the caret; the caret after the mark. */
export function attachMarked(prompt: Prompt, cursor: number, part: Attachment, locale: BuffI18n.Locale) {
  const held = prompt.flatMap((item) => (isAttachment(item) && item.mark !== undefined ? [item.mark] : []))
  const marked = { ...part, mark: BuffComposerParts.nextMarkNumber(held) }
  const text = promptText(prompt)
  const at = Math.max(0, Math.min(cursor, text.length))
  const label = BuffComposerParts.markLabel(facts(marked, marked.mark), locale)
  const placed = BuffComposerParts.insertMark(text, at, label)
  const put = placed.text.slice(at, placed.caret)
  return { prompt: [...insertText(prompt, at, put), marked], cursor: placed.caret }
}

/** The prompt without attachment `id` and without its mark. */
export function dropAttachment(prompt: Prompt, id: string): Prompt {
  const part = prompt.find((item) => isAttachment(item) && item.id === id)
  if (!part || !isAttachment(part)) return prompt
  const rest = prompt.filter((item) => item !== part)
  const n = part.mark
  if (n === undefined) return rest
  return withOffsets(
    rest.map((item) => (item.type === "text" ? { ...item, content: BuffComposerParts.dropMark(item.content, n) } : item)),
  )
}

/** The prompt without the marked attachments whose marks are no longer in the text. */
export function keepMarked(prompt: Prompt): Prompt {
  const present = new Set(BuffComposerParts.findMarks(promptText(prompt)).map((mark) => mark.n))
  const kept = prompt.filter((part) => !isAttachment(part) || part.mark === undefined || present.has(part.mark))
  return kept.length === prompt.length ? prompt : kept
}

/** The prompt with the marks `held` has already taken given free numbers, in the text and on the attachments. */
export function renumbered(prompt: Prompt, held: readonly number[]): Prompt {
  const own = prompt.flatMap((part) => (isAttachment(part) && part.mark !== undefined ? [part.mark] : []))
  const taken = [...held, ...own]
  const next = new Map<number, number>()
  for (const n of own.filter((n) => held.includes(n))) {
    const free = BuffComposerParts.nextMarkNumber(taken)
    taken.push(free)
    next.set(n, free)
  }
  if (next.size === 0) return prompt
  return withOffsets(
    prompt.map((part) => {
      if (isAttachment(part)) return part.mark === undefined ? part : { ...part, mark: next.get(part.mark) ?? part.mark }
      if (part.type !== "text") return part
      const content = BuffComposerParts.findMarks(part.content).reduceRight((text, mark) => {
        const n = next.get(mark.n)
        if (n === undefined) return text
        return text.slice(0, mark.start) + mark.label.replace(/ \d+/, ` ${n}`) + text.slice(mark.end)
      }, part.content)
      return { ...part, content }
    }),
  )
}

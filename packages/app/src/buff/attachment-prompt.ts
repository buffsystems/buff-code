import { BuffComposerParts } from "@opencode/schema/buff-composer-parts"
import { appendPrompt, isAttachment, promptLength } from "@/composer/prompt-parts"
import type { BuffTextAttachmentPart, Prompt } from "@/composer/state"

/**
 * Чипы вставленного текста и цитаты в черновике (#459): как сделать чип и как развернуть его
 * обратно в текст поля. Цитата разворачивается цитатой — тем, что получила бы модель.
 */

export function chipPart(kind: BuffTextAttachmentPart["kind"], text: string, id: string): BuffTextAttachmentPart {
  return { type: "buff-text", id, kind, text }
}

export function expandChip(prompt: Prompt, id: string): Prompt {
  const chip = prompt.find((part): part is BuffTextAttachmentPart => part.type === "buff-text" && part.id === id)
  if (!chip) return prompt
  const content = chip.kind === "quote" ? BuffComposerParts.quoteBlock(chip.text) : chip.text
  const rest = prompt.filter((part) => part !== chip)
  const inPlace = chip.mark === undefined ? undefined : inPlaceOfMark(rest, chip.mark, content)
  if (inPlace) return inPlace
  const insert = { type: "text" as const, content, start: 0, end: content.length }
  if (promptLength(rest) === 0) return [...rest.filter(isAttachment), insert]
  return appendPrompt(rest, [insert])
}

/** Buff (#1146): the text in place of the chip's mark, when the mark is in the field. */
function inPlaceOfMark(prompt: Prompt, n: number, content: string): Prompt | undefined {
  const at = prompt.findIndex(
    (part) => part.type === "text" && BuffComposerParts.findMarks(part.content).some((mark) => mark.n === n),
  )
  if (at < 0) return undefined
  let offset = 0
  return prompt.map((part, index) => {
    if (isAttachment(part)) return part
    const mark = index === at ? BuffComposerParts.findMarks(part.content).find((item) => item.n === n) : undefined
    const text = mark ? part.content.slice(0, mark.start) + content + part.content.slice(mark.end) : part.content
    const next = { ...part, content: text, start: offset, end: offset + text.length }
    offset = next.end
    return next
  })
}

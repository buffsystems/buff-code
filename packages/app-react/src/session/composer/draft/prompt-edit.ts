// Editing a composer prompt's text around its mention pills (#584): text at a caret, a mention over
// a typed query, and the offsets that follow. Attachments sit beside the text and keep no offsets.

import { isAttachment } from "@opencode/app/react-reuse/composer-prompt-parts"
import type { Prompt } from "@opencode/app/react-reuse/composer-schema"
import type { Mention } from "./draft"

export function insertText(prompt: Prompt, cursor: number, content: string): Prompt {
  let position = 0
  let inserted = false
  const parts = prompt.flatMap<Prompt[number]>((part) => {
    if (isAttachment(part)) return [part]
    const start = position
    position += part.content.length
    if (inserted) return [part]
    if (part.type === "text" && cursor >= start && cursor <= position) {
      inserted = true
      const offset = cursor - start
      return [{ ...part, content: part.content.slice(0, offset) + content + part.content.slice(offset) }]
    }
    if (cursor > start) return [part]
    inserted = true
    return [{ type: "text", content, start: 0, end: 0 }, part]
  })
  if (!inserted) parts.push({ type: "text", content, start: 0, end: 0 })
  return withOffsets(parts)
}

export function insertMention(prompt: Prompt, start: number, end: number, mention: Mention): Prompt {
  if (start === 0 && end === 0) return withOffsets([mention, { type: "text", content: " ", start: 0, end: 0 }, ...prompt])
  let position = 0
  const parts = prompt.flatMap<Prompt[number]>((part) => {
    if (isAttachment(part)) return [part]
    const partStart = position
    position += part.content.length
    if (part.type !== "text" || start < partStart || end > position) return [part]
    const before = part.content.slice(0, start - partStart)
    const after = part.content.slice(end - partStart)
    return [
      ...(before ? [{ type: "text" as const, content: before, start: 0, end: 0 }] : []),
      mention,
      { type: "text" as const, content: ` ${after}`, start: 0, end: 0 },
    ]
  })
  return withOffsets(parts)
}

export function withOffsets(prompt: Prompt): Prompt {
  let offset = 0
  return prompt.map((part) => {
    if (isAttachment(part)) return part
    const next = { ...part, start: offset, end: offset + part.content.length }
    offset = next.end
    return next
  })
}

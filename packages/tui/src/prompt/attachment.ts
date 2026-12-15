import type { PromptInput } from "@opencode/schema"
import { BuffComposerParts } from "@opencode/schema/buff-composer-parts"
import type { BuffI18n } from "@opencode/schema/buff-i18n"

type PromptFile = PromptInput.FileAttachment
type PromptFileIdentity = Pick<PromptFile, "uri" | "name" | "description">
type ProjectedFile = Readonly<{
  data: string
  mime: string
  source: { type: string }
  name?: string
  description?: string
  mention?: { text: string }
}>

function attachmentKind(uri: string) {
  if (uri.startsWith("data:image/")) return "image"
  if (uri.startsWith("data:application/pdf;")) return "file"
  return undefined
}

function attachmentMetadata(file: PromptFileIdentity) {
  return JSON.stringify([file.name ?? null, file.description ?? null])
}

function deduplicateByIdentity<T>(
  items: readonly T[],
  identity: (item: T) => { metadata: string; payload: string } | undefined,
) {
  const seen = new Map<string, Set<string>>()
  return items.filter((item) => {
    const key = identity(item)
    if (!key) return true
    const payloads = seen.get(key.metadata) ?? new Set<string>()
    if (payloads.has(key.payload)) return false
    payloads.add(key.payload)
    seen.set(key.metadata, payloads)
    return true
  })
}

export function deduplicatePromptImages(files: readonly PromptFile[] | undefined) {
  if (!files || files.length < 2) return files
  return deduplicateByIdentity(files, (file) =>
    file.uri.startsWith("data:image/") && file.mention?.text
      ? {
          metadata: JSON.stringify([file.name ?? null, file.description ?? null, file.mention.text]),
          payload: file.uri,
        }
      : undefined,
  )
}

export function preserveMentionlessPromptAttachments(
  files: readonly PromptFile[] | undefined,
  mentioned: PromptFile[],
) {
  if (!files) return mentioned
  const tracked = mentioned.values()
  return files.flatMap((file) => {
    if (!file.mention?.text) return [file]
    const next = tracked.next()
    return next.done ? [] : [next.value]
  })
}

export function deduplicateVisibleImages<T extends ProjectedFile>(files: readonly T[]) {
  return deduplicateByIdentity(files, (file) =>
    file.mime.startsWith("image/") && file.source.type === "inline" && file.mention?.text
      ? {
          metadata: JSON.stringify([file.mime, file.name ?? null, file.description ?? null, file.mention.text]),
          payload: file.data,
        }
      : undefined,
  )
}

/**
 * An attachment's mark (#1146): «[Image 1]», «[File 2: a.pdf]» in the console's language, the lowest
 * number neither a file nor a paste (`held`) holds; the same picture pasted again keeps its mark.
 */
export function promptAttachmentLabel(
  files: readonly PromptFile[] | undefined,
  file: PromptFileIdentity,
  locale: BuffI18n.Locale,
  held: readonly number[] = [],
) {
  const kind = attachmentKind(file.uri)
  if (!kind) throw new Error(`Unsupported inline attachment: ${file.uri}`)
  const metadata = attachmentMetadata(file)
  const existing =
    kind === "image"
      ? files?.find(
          (candidate) =>
            candidate.uri === file.uri && attachmentMetadata(candidate) === metadata && candidate.mention?.text,
        )?.mention?.text
      : undefined
  if (existing) return existing

  const n = BuffComposerParts.nextMarkNumber([...heldMarks(files, []), ...held])
  if (kind === "image") return BuffComposerParts.markLabel({ kind, n }, locale)
  return BuffComposerParts.markLabel({ kind, n, name: file.name ?? "document.pdf" }, locale)
}

type Pasted = Readonly<{ text: string; name?: string; source: Readonly<{ start: number; end: number; text: string }> }>

/** The only mark a label is, if it is one. */
function markOf(label: string | undefined) {
  const mark = label ? BuffComposerParts.findMarks(label)[0] : undefined
  return mark && mark.label === label ? mark : undefined
}

/** The mark numbers the prompt holds: its files' and its folded pastes'. */
export function heldMarks(files: readonly PromptFile[] | undefined, pasted: readonly Pasted[]): number[] {
  return [...(files ?? []).map((file) => file.mention?.text), ...pasted.map((part) => part.source.text)].flatMap(
    (label) => {
      const mark = markOf(label)
      return mark ? [mark.n] : []
    },
  )
}

/** A folded paste's mark: «[Текст 1: 3 строки]», or a pasted file's «[Файл 2: logo.svg]». */
export function pasteMark(text: string, held: readonly number[], locale: BuffI18n.Locale, name?: string) {
  const n = BuffComposerParts.nextMarkNumber(held)
  if (name) return BuffComposerParts.markLabel({ kind: "file", n, name }, locale)
  return BuffComposerParts.markLabel({ kind: "text", n, lines: BuffComposerParts.lineCount(text) }, locale)
}

/**
 * Folded pastes as the model gets them (#1146): each a text/plain inline file mentioned by its mark.
 * A placeholder of an older draft is no mark — it is expanded into the text as before.
 */
export function pastedFiles(pasted: readonly Pasted[]): PromptFile[] {
  return pasted.flatMap((part) => {
    const mark = markOf(part.source.text)
    if (!mark) return []
    return [
      {
        uri: `data:text/plain;base64,${Buffer.from(part.text).toString("base64")}`,
        name: part.name ?? `text-${mark.n}.txt`,
        mention: { start: part.source.start, end: part.source.end, text: mark.label },
      },
    ]
  })
}

/** The number of the mark a mention is — «1» for «[Картинка 1]»; none for an @-mention. */
export const markNumber = (label: string | undefined) => markOf(label)?.n

/** Whether a folded paste's placeholder is a mark (a file to send) rather than text to expand. */
export const isMarkedPaste = (part: Pasted) => markOf(part.source.text) !== undefined

/**
 * Mark mentions placed where the marks stand in the text as sent, in characters (the box counts
 * columns): the window and the model read them from the text. Other mentions stay as they are.
 */
export function placeMarkMentions(text: string, files: readonly PromptFile[]): PromptFile[] {
  const marks = BuffComposerParts.findMarks(text)
  return files.map((file) => {
    const mark = markOf(file.mention?.text)
    const found = mark ? marks.find((item) => item.label === mark.label) : undefined
    return found ? { ...file, mention: { start: found.start, end: found.end, text: found.label } } : file
  })
}

/** A sent message's text as words and the marks its files hold (#1146), in order. */
export function messagePieces(
  text: string,
  files: readonly Readonly<{ mention?: Readonly<{ text: string }> }>[],
): { text: string; mark?: number }[] {
  const held = new Set(files.flatMap((file) => markOf(file.mention?.text)?.n ?? []))
  const pieces: { text: string; mark?: number }[] = []
  let at = 0
  for (const mark of BuffComposerParts.findMarks(text)) {
    if (!held.has(mark.n)) continue
    if (mark.start > at) pieces.push({ text: text.slice(at, mark.start) })
    pieces.push({ text: mark.label, mark: mark.n })
    at = mark.end
  }
  if (at < text.length || pieces.length === 0) pieces.push({ text: text.slice(at) })
  return pieces
}

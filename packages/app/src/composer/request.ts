import { getFilename } from "@opencode/util/path"
import { BuffComposerParts } from "@opencode/schema/buff-composer-parts"
import type { BuffTextAttachmentPart } from "./state"
import type { FileSelection } from "@/workspaces/files/model"
import { encodeFilePath } from "@/workspaces/files/path"
import type { AgentPart, FileAttachmentPart, ImageAttachmentPart, PathAttachmentPart, Prompt, SkillPart } from "@/composer/state"
import {
  formatAttachmentReference,
  formatCommentNote,
  type PromptAttachmentReference,
  type PromptComment,
} from "@/composer/comment-note"

// Network fields feed both boundaries; display fields keep desktop-only rendering details in the local echo.
type PromptRequest = {
  text: string
  displayText: string
  files: { uri: string; mime: string; name?: string; mention?: { start: number; end: number; text: string } }[]
  agents: { name: string; mention?: { start: number; end: number; text: string } }[]
  skills: { id: string; name: string; mention?: { start: number; end: number; text: string } }[]
  comments: PromptComment[]
  attachments: PromptAttachmentReference[]
}

type ContextFile = {
  key: string
  type: "file"
  path: string
  selection?: FileSelection
  comment?: string
  commentID?: string
  commentOrigin?: "review" | "file"
  preview?: string
}

type BuildPromptRequestInput = {
  prompt: Prompt
  context: ContextFile[]
  images: (Omit<ImageAttachmentPart, "blob"> & { dataUrl: string })[]
  text: string
  sessionDirectory: string
}

const absolute = (directory: string, path: string) => {
  if (path.startsWith("/")) return path
  if (/^[A-Za-z]:[\\/]/.test(path) || /^[A-Za-z]:$/.test(path)) return path
  if (path.startsWith("\\\\") || path.startsWith("//")) return path
  return `${directory.replace(/[\\/]+$/, "")}/${path}`
}

const fileQuery = (selection: FileSelection | undefined) =>
  selection ? `?start=${selection.startLine}&end=${selection.endLine}` : ""

const mention = /(^|[\s([{"'])@(\S+)/g

const parseCommentMentions = (comment: string) => {
  return Array.from(comment.matchAll(mention)).flatMap((match) => {
    const path = (match[2] ?? "").replace(/[.,!?;:)}\]"']+$/, "")
    if (!path) return []
    return [path]
  })
}

const isFileAttachment = (part: Prompt[number]): part is FileAttachmentPart => part.type === "file"
const isAgentAttachment = (part: Prompt[number]): part is AgentPart => part.type === "agent"
const isSkillAttachment = (part: Prompt[number]): part is SkillPart => part.type === "skill"
const isPathAttachment = (part: Prompt[number]): part is PathAttachmentPart => part.type === "path"

export function buildPromptRequest(input: BuildPromptRequestInput): PromptRequest {
  const skills = input.prompt.filter(isSkillAttachment).map((attachment) => ({
    id: attachment.id,
    name: attachment.name,
    mention: { start: attachment.start, end: attachment.end, text: attachment.content },
  }))
  const files = input.prompt.filter(isFileAttachment).map((attachment) => {
    const path = absolute(input.sessionDirectory, attachment.path)
    return {
      uri: attachment.url ?? `file://${encodeFilePath(path)}${fileQuery(attachment.selection)}`,
      mime: attachment.mime ?? "text/plain",
      name: attachment.filename ?? getFilename(attachment.path),
      mention: { start: attachment.start, end: attachment.end, text: attachment.content },
    }
  })

  const agents = input.prompt.filter(isAgentAttachment).map((attachment) => ({
    name: attachment.name,
    mention: { start: attachment.start, end: attachment.end, text: attachment.content },
  }))

  const used = new Set(files.map((file) => file.uri))
  const comments: PromptComment[] = []
  const context = input.context.flatMap((item) => {
    const path = absolute(input.sessionDirectory, item.path)
    const uri = `file://${encodeFilePath(path)}${fileQuery(item.selection)}`
    const comment = item.comment?.trim()
    if (!comment && used.has(uri)) return []
    used.add(uri)

    const file = { uri, mime: "text/plain", name: getFilename(item.path) }
    if (!comment) return [file]

    comments.push({
      path: item.path,
      selection: item.selection,
      comment,
      preview: item.preview,
      origin: item.commentOrigin,
    })
    const mentions = parseCommentMentions(comment).flatMap((path) => {
      const uri = `file://${encodeFilePath(absolute(input.sessionDirectory, path))}`
      if (used.has(uri)) return []
      used.add(uri)
      return [{ uri, mime: "text/plain", name: getFilename(path) }]
    })
    return [file, ...mentions]
  })

  // Buff (#1146): вложение с меткой — там, где его метка стоит в тексте; модель получает ту же метку.
  const typedText = input.text.trim() ? input.text : ""
  const marks = BuffComposerParts.findMarks(typedText)
  const markOf = (n: number | undefined) => {
    const mark = n === undefined ? undefined : marks.find((item) => item.n === n)
    return mark ? { mention: { start: mark.start, end: mark.end, text: mark.label } } : {}
  }
  const inline = input.images.map((attachment) => ({
    uri: attachment.dataUrl,
    mime: attachment.mime,
    name: attachment.sourcePath ?? attachment.filename,
    ...markOf(attachment.mark),
  }))
  // Like comments, path references reach the model as text and the message UI through metadata.
  const attachments = input.prompt.filter(isPathAttachment).map((part) => {
    const mark = markOf(part.mark).mention?.text
    return { name: part.filename, mime: part.mime, path: part.path, ...(mark ? { mark } : {}) }
  })

  const chips = input.prompt.filter((part): part is BuffTextAttachmentPart => part.type === "buff-text")
  // Свёрнутый текст и цитата с меткой — файлом text/plain в запросе, на месте своей метки.
  const blocks = chips.flatMap((chip) => {
    const placed = markOf(chip.mark)
    if (!placed.mention) return []
    const content = chip.kind === "quote" ? BuffComposerParts.quoteBlock(chip.text) : chip.text
    return [
      {
        uri: textDataUrl(content),
        mime: "text/plain",
        name: `${chip.kind === "quote" ? "quote" : "text"}-${chip.mark}.txt`,
        ...placed,
      },
    ]
  })
  // Buff (#459): вставленный текст и цитаты без метки — целиком, сразу после набранного.
  const typed = BuffComposerParts.appendTo(
    typedText,
    chips.filter((chip) => !markOf(chip.mark).mention),
  )
  return {
    text: [
      ...(typed.trim() ? [typed] : []),
      ...attachments.map(formatAttachmentReference),
      ...comments.map(formatCommentNote),
    ].join("\n"),
    displayText: typed || input.text,
    files: [...files, ...context, ...inOrderOfMarks([...inline, ...blocks])],
    agents,
    skills,
    comments,
    attachments,
  }
}

function textDataUrl(text: string) {
  const bytes = new TextEncoder().encode(text)
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")
  return `data:text/plain;base64,${btoa(binary)}`
}

/** Buff (#1146): unmarked attachments first, as before; marked ones in the order their marks stand. */
function inOrderOfMarks<T extends { mention?: { start: number } }>(files: T[]) {
  const marked = files.filter((file) => file.mention)
  return [
    ...files.filter((file) => !file.mention),
    ...marked.toSorted((a, b) => (a.mention?.start ?? 0) - (b.mention?.start ?? 0)),
  ]
}

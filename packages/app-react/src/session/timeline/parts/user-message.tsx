import { agentLabel } from "../../agent-label"
import { Button, Dialog, DialogBody } from "@buff/ui/react"
import type {
  ModelRef,
  PromptAgentAttachment,
  PromptFileAttachment,
  SessionMessageUser,
} from "@opencode/client/promise"
import type { SessionUserAttachmentReference, SessionUserComment } from "@opencode/session-ui/actions"
import { attached, markNumber, typeLabel } from "@opencode/session-ui/message-file"
import { BuffComposerParts } from "@opencode/schema/buff-composer-parts"
import { getFilename, getFilenameTruncated } from "@opencode/util/path"
import { FileText } from "lucide-react"
import { useState, type ReactNode } from "react"
import { useI18n } from "../../../i18n/provider"
import { useTimeline } from "../context"
import { MessageActionButton, useCopied, writeClipboard } from "./text"
import { Markdown } from "../markdown/markdown"
import { openMathFrom, splitMath } from "@opencode/ui/context/math-delimiters"

function AttachmentCard(props: { title: string; hover?: string; mark?: number; onClick?: () => void; children: ReactNode }) {
  return (
    <div
      data-component="attachment-card"
      data-clickable={props.onClick ? "true" : undefined}
      className="timeline-attachment"
      title={props.hover}
      onClick={props.onClick}
    >
      {props.mark !== undefined && <MarkNumber n={props.mark} />}
      <span data-slot="attachment-card-title" className="timeline-attachment__title">
        {props.title}
      </span>
      <span data-slot="attachment-card-subtitle" className="timeline-attachment__subtitle">
        {props.children}
      </span>
    </div>
  )
}

function Comments(props: { comments: SessionUserComment[]; bounded: boolean }) {
  const i18n = useI18n()
  const [expanded, setExpanded] = useState(false)
  const shown = props.bounded && !expanded ? props.comments.slice(0, 5) : props.comments
  return (
    <div data-slot="user-message-comments" data-bounded={props.bounded ? "true" : undefined}>
      {shown.map((comment, index) => (
        <AttachmentCard key={index} title={comment.comment} hover={comment.comment}>
          <FileText aria-hidden className="size-3.5" />
          <span>
            {getFilenameTruncated(comment.path, 14)}
            {comment.selection &&
              (comment.selection.startLine === comment.selection.endLine
                ? `:${comment.selection.startLine}`
                : `:${comment.selection.startLine}-${comment.selection.endLine}`)}
          </span>
        </AttachmentCard>
      ))}
      {props.bounded && props.comments.length > 5 && !expanded && (
        <Button size="sm" variant="ghost" onClick={() => setExpanded(true)}>
          {i18n.t("ui.common.showMore")}
        </Button>
      )}
    </div>
  )
}

type Reference = { start: number; end: number; type: "file" | "agent" } | MarkReference
type MarkReference = { start: number; end: number; type: "mark"; mark: BuffComposerParts.MarkSpan; file?: PromptFileAttachment }

/**
 * Buff (#1146): where the attachments' marks stand in the text — a file by its mention, a file sent
 * by path by the mark its reference names.
 */
export function markReferences(
  text: string,
  files: readonly PromptFileAttachment[],
  references: readonly SessionUserAttachmentReference[],
): MarkReference[] {
  const marks = BuffComposerParts.findMarks(text)
  const at = (start: number, label: string) => marks.find((mark) => mark.start === start && mark.label === label)
  const byLabel = (label: string) => marks.find((mark) => mark.label === label)
  return [
    ...files.flatMap((file) => {
      const mark = file.mention && markNumber(file) !== undefined ? at(file.mention.start, file.mention.text) : undefined
      return mark ? [{ start: mark.start, end: mark.end, type: "mark" as const, mark, file }] : []
    }),
    ...references.flatMap((reference) => {
      const mark = reference.mark ? byLabel(reference.mark) : undefined
      return mark ? [{ start: mark.start, end: mark.end, type: "mark" as const, mark }] : []
    }),
  ]
}

/** What a mark is called on its press: «Картинка», «report.pdf», «Текст · 120 строк» (as @buff/ui). */
export function markName(mark: BuffComposerParts.MarkSpan): string {
  const word = mark.label.slice(1, mark.label.indexOf(" "))
  if (!mark.detail) return word
  return mark.kind === "file" ? mark.detail : `${word} · ${mark.detail}`
}

function HighlightedText(props: {
  text: string
  files: PromptFileAttachment[]
  agents: PromptAgentAttachment[]
  marks: MarkReference[]
  onMark(file: PromptFileAttachment): void
}) {
  const references: Reference[] = [
    ...props.marks,
    ...props.files.flatMap((file) =>
      file.mention && markNumber(file) === undefined
        ? [{ start: file.mention.start, end: file.mention.end, type: "file" as const }]
        : [],
    ),
    ...props.agents.flatMap((agent) =>
      agent.mention ? [{ start: agent.mention.start, end: agent.mention.end, type: "agent" as const }] : [],
    ),
  ].toSorted((a, b) => a.start - b.start)
  const { segments, last } = references.reduce(
    (result, reference) => {
      if (reference.start < result.last) return result
      const before = reference.start > result.last ? [{ text: props.text.slice(result.last, reference.start) }] : []
      return {
        segments: [...result.segments, ...before, { text: props.text.slice(reference.start, reference.end), reference }],
        last: reference.end,
      }
    },
    { segments: [] as { text: string; reference?: Reference }[], last: 0 },
  )
  const all: { text: string; reference?: Reference }[] =
    last < props.text.length ? [...segments, { text: props.text.slice(last) }] : segments
  return (
    <>
      {all.map((segment, index) => {
        const reference = segment.reference
        if (reference?.type === "mark") return <Mark key={index} reference={reference} onOpen={props.onMark} />
        return (
          <span key={index} data-highlight={reference?.type}>
            {reference && segment.text.startsWith("@") ? (
              <>
                <span data-slot="user-message-mention-prefix">@</span>
                {segment.text.slice(1)}
              </>
            ) : (
              segment.text
            )}
          </span>
        )
      })}
    </>
  )
}

/** Buff (#1146): an attachment's mark in a sent message — its number and word; a press opens it. */
function Mark(props: { reference: MarkReference; onOpen(file: PromptFileAttachment): void }) {
  const { mark, file } = props.reference
  const face = (
    <>
      <span className="timeline-mark__n" aria-hidden>
        {mark.n}
      </span>
      {markName(mark)}
    </>
  )
  if (!file)
    return (
      <span className="timeline-mark" data-highlight="mark" title={mark.label.slice(1, -1)}>
        {face}
      </span>
    )
  return (
    <button
      type="button"
      className="timeline-mark"
      data-highlight="mark"
      aria-label={mark.label.slice(1, -1)}
      onClick={() => props.onOpen(file)}
    >
      {face}
    </button>
  )
}

function MarkNumber(props: { n: number }) {
  return (
    <span className="timeline-mark__n timeline-mark__n--corner" aria-hidden>
      {props.n}
    </span>
  )
}

/** The text of an inline file sent as a data URL; none for any other source. */
export function inlineText(url: string): string | undefined {
  const match = /^data:[^,]*;base64,(.*)$/s.exec(url)
  if (!match) return undefined
  const bytes = Uint8Array.from(atob(match[1] ?? ""), (char) => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

/**
 * The person's own line breaks, kept as Markdown reads it (#1002): a single break becomes a hard
 * one; code fences are left as written.
 */
export function withBreaks(text: string): string {
  return text
    .split(/(^```[\s\S]*?^```[^\n]*$)/m)
    .map((part, i) => (i % 2 ? part : part.replace(/([^\n])\n(?=[^\n])/g, "$1  \n")))
    .join("")
}

// Brackets are left alone: after an escaped backslash, `\\(` would read as a formula's opening again.
const escaped = (source: string) => source.replace(/[\\$*_`~<>&|#+=-]/g, "\\$&")

/**
 * The person's own LaTeX, shown as typed (autonomous-dev/cloud-front#1038): formulas are drawn in
 * answers only. Each formula the delimiter rules find — and one left open — is escaped for
 * Markdown, which would otherwise draw it or eat its backslashes. Code fences are left as written.
 */
export function typedMath(text: string): string {
  if (!text.includes("\\") && !text.includes("$")) return text
  return text
    .split(/(^```[\s\S]*?^```[^\n]*$)/m)
    .map((part, i) => {
      if (i % 2) return part
      const whole = splitMath(part)
        .map((piece) => (piece.kind === "math" ? escaped(piece.source) : piece.text))
        .join("")
      const open = openMathFrom(whole)
      return open < 0 ? whole : whole.slice(0, open) + escaped(whole.slice(open, open + 2)) + whole.slice(open + 2)
    })
    .join("")
}

/** A prompt as sent: its text with mentions, attachments, comments, and who it went to. */
export function UserMessage(props: {
  sessionID: string
  message: SessionMessageUser
  text: string
  agent: string
  model: ModelRef
  modelName: string
  comments: SessionUserComment[]
  references: SessionUserAttachmentReference[]
}) {
  const i18n = useI18n()
  const timeline = useTimeline()
  const [copied, markCopied] = useCopied()
  const [reverting, setReverting] = useState(false)
  const [preview, setPreview] = useState<{ src: string; alt: string }>()
  const [textPreview, setTextPreview] = useState<{ title: string; text: string }>()
  const attachments = (props.message.files ?? []).filter(attached)
  const inlineFiles = (props.message.files ?? []).filter((file) => !!file.mention)
  const marks = markReferences(props.text, inlineFiles, props.references)
  const fileUrl = (file: PromptFileAttachment) =>
    file.source.type === "uri" ? file.source.uri : `data:${file.mime};base64,${file.data}`
  // Buff (#1146): a press on a mark or a card opens the attachment — a picture large, a text whole.
  const open = (file: PromptFileAttachment) => {
    const name = file.name ?? i18n.t("ui.message.attachment.alt")
    if (file.mime.startsWith("image/")) return setPreview({ src: fileUrl(file), alt: name })
    const text = file.mime === "text/plain" ? inlineText(fileUrl(file)) : undefined
    if (text !== undefined) return setTextPreview({ title: getFilename(name), text })
    timeline.actions.openAttachment?.(file)
  }
  const head = [props.agent ? agentLabel(props.agent, i18n.buff.t) : "", props.modelName]
    .filter(Boolean)
    .join(" · ")
  const stamp = new Intl.DateTimeFormat(i18n.intl, { timeStyle: "short" }).format(props.message.time.created)
  const revert = timeline.actions.revert
  const copyLabel = copied ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")
  return (
    <div data-component="user-message" data-timeline-part-id={props.text ? `${props.message.id}:text:0` : undefined}>
      {props.text ? (
        <div data-slot="user-message-body" className="timeline-user__body">
          <div
            data-slot="user-message-text"
            dir="auto"
            data-comments={props.comments.length > 0 ? "true" : undefined}
            className="timeline-user__text"
          >
            {/* Markdown like an answer (#1002); a prompt with mentions keeps them highlighted. */}
            {inlineFiles.length || marks.length || props.message.agents?.length ? (
              <HighlightedText
                text={props.text}
                files={inlineFiles}
                agents={props.message.agents ?? []}
                marks={marks}
                onMark={open}
              />
            ) : (
              <Markdown
                className="timeline-user__markdown"
                text={withBreaks(typedMath(props.text))}
                cacheKey={`user:${props.message.id}`}
              />
            )}
            {props.comments.length > 0 && <Comments comments={props.comments} bounded />}
          </div>
        </div>
      ) : (
        props.comments.length > 0 && <Comments comments={props.comments} bounded={false} />
      )}
      {(attachments.length > 0 || props.references.length > 0) && (
        <div data-slot="user-message-attachments" className="timeline-user__attachments">
          {props.references.map((file) => (
            <AttachmentCard
              key={file.path}
              title={file.name}
              hover={file.path}
              mark={file.mark ? BuffComposerParts.findMarks(file.mark)[0]?.n : undefined}
            >
              {typeLabel(file.name, file.mime, i18n.t("ui.common.file"))}
            </AttachmentCard>
          ))}
          {attachments.map((file, index) => {
            const url = fileUrl(file)
            const name = file.name ?? i18n.t("ui.message.attachment.alt")
            const mark = markNumber(file)
            if (file.mime.startsWith("image/"))
              return (
                <div
                  key={index}
                  data-slot="user-message-attachment"
                  data-type="image"
                  data-clickable="true"
                  className="timeline-user__image"
                  onClick={() => open(file)}
                >
                  {mark !== undefined && <MarkNumber n={mark} />}
                  <img data-slot="user-message-attachment-image" src={url} alt={name} />
                </div>
              )
            const opens = !!timeline.actions.openAttachment || (file.mime === "text/plain" && url.startsWith("data:"))
            return (
              <AttachmentCard
                key={index}
                title={getFilename(name)}
                hover={name}
                mark={mark}
                onClick={opens ? () => open(file) : undefined}
              >
                {typeLabel(name, file.mime, i18n.t("ui.common.file"))}
              </AttachmentCard>
            )
          })}
        </div>
      )}
      {(props.text || props.comments.length > 0) && (
        <div data-slot="user-message-copy-wrapper" className="timeline-meta timeline-meta--end">
          <span data-slot="user-message-meta-wrap" className="timeline-meta__text">
            {head && <span data-slot="user-message-meta">{head}</span>}
            {head && <span data-slot="user-message-meta-sep">{" · "}</span>}
            <span data-slot="user-message-meta-tail">{stamp}</span>
          </span>
          {revert && (
            <MessageActionButton
              icon="reset"
              label={i18n.t("ui.message.revertMessage")}
              disabled={reverting}
              onClick={() => {
                if (reverting) return
                setReverting(true)
                void Promise.resolve(revert({ sessionID: props.sessionID, messageID: props.message.id })).finally(() =>
                  setReverting(false),
                )
              }}
            />
          )}
          {props.text && (
            <MessageActionButton
              icon={copied ? "check" : "copy"}
              label={copyLabel}
              onClick={() => void writeClipboard(props.text).then((done) => done && markCopied())}
            />
          )}
          {timeline.actions.share && (
            <MessageActionButton
              icon="share"
              label={i18n.buff.t("Share this message")}
              onClick={() => timeline.actions.share?.(props.message.id)}
            />
          )}
        </div>
      )}
      {textPreview && (
        <Dialog
          open
          onOpenChange={(open) => !open && setTextPreview(undefined)}
          title={textPreview.title}
          size="lg"
          closeLabel={i18n.t("ui.common.close")}
        >
          <DialogBody>
            <pre className="ui-code-block timeline-user__text-preview">{textPreview.text}</pre>
          </DialogBody>
        </Dialog>
      )}
      {preview && (
        <Dialog open onOpenChange={(open) => !open && setPreview(undefined)} title={preview.alt} size="lg" closeLabel={i18n.t("ui.common.close")}>
          <DialogBody>
            <img src={preview.src} alt={preview.alt} className="max-h-[70vh] w-full object-contain" />
          </DialogBody>
        </Dialog>
      )}
    </div>
  )
}

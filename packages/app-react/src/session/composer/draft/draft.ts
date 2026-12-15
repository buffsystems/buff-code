// One composer draft (#584): the prompt, caret, mode, retry marker, model mirror and review-comment
// context of a session or a new-session tab, over a persisted document. A port of the Solid
// composer state (state.ts) and the editor's draft actions (editor/actions.ts) as plain functions.

import { isAttachment, promptLength, clonePrompt } from "@opencode/app/react-reuse/composer-prompt-parts"
import {
  ComposerStore,
  DEFAULT_PROMPT,
  contextItemKey,
  type AgentPart,
  type BuffTextAttachmentPart,
  type ContextItem,
  type FileAttachmentPart,
  type FileContextItem,
  type ImageAttachmentPart,
  type PathAttachmentPart,
  type Prompt,
  type PromptModel,
  type SkillPart,
} from "@opencode/app/react-reuse/composer-schema"
import type { BuffI18n } from "@opencode/schema/buff-i18n"
import { createPersistedDocument, type DocumentHost, type DocumentTarget } from "./document"
import { attachMarked, dropAttachment } from "./marks"
import { insertMention, insertText } from "./prompt-edit"

export type ComposerDocument = ComposerStore
export type ComposerMode = "normal" | "shell"
export type ComposerRetry = NonNullable<ComposerStore["retry"]>
export type Mention = FileAttachmentPart | AgentPart | SkillPart
export type Attachment = ImageAttachmentPart | PathAttachmentPart | BuffTextAttachmentPart

export function emptyComposer(): ComposerStore {
  return { prompt: clonePrompt(DEFAULT_PROMPT), context: { items: [] } }
}

export function isCommentItem(item: ContextItem) {
  return item.type === "file" && !!item.comment?.trim()
}

export function promptText(prompt: Prompt) {
  return prompt.map((part) => ("content" in part ? part.content : "")).join("")
}

export function createComposerDraft(input: { host: DocumentHost; target: DocumentTarget }) {
  const document = createPersistedDocument({
    host: input.host,
    target: input.target,
    schema: ComposerStore,
    initial: emptyComposer(),
  })
  const state = () => document.store.get()
  const set = document.set
  const edit = (update: Partial<ComposerStore>) => set((current) => ({ ...current, ...update }))
  const clearRetry = () => {
    if (state().retry !== undefined) edit({ retry: undefined })
  }
  const items = (update: (items: ComposerStore["context"]["items"]) => ComposerStore["context"]["items"]) => {
    set((current) => ({ ...current, context: { ...current.context, items: update(current.context.items) } }))
    clearRetry()
  }

  const draft = {
    store: document.store,
    ready: document.ready,
    isReady: document.isReady,
    flush: document.flush,
    state,
    current: () => state().prompt,
    cursor: () => state().cursor,
    mode: () => state().mode ?? "normal",
    retry: () => state().retry,
    model: () => state().model,
    contextItems: () => state().context.items,

    /** Replace the prompt (and the caret when given); a new prompt is never a retry. */
    set(prompt: Prompt, cursor?: number) {
      edit({ prompt: clonePrompt(prompt), ...(cursor !== undefined ? { cursor } : {}), retry: undefined })
    },
    reset() {
      edit({ prompt: clonePrompt(DEFAULT_PROMPT), cursor: 0, retry: undefined })
    },
    /** The editor's own write: its parsed prompt, kept without a copy. */
    setPrompt(prompt: Prompt, cursor?: number) {
      edit({ prompt, ...(cursor !== undefined ? { cursor } : {}), retry: undefined })
    },
    setCursor(cursor: number) {
      if (state().cursor === cursor) return
      edit({ cursor })
    },
    setMode(mode: ComposerMode) {
      if (state().mode === mode && state().retry === undefined) return
      edit({ mode, retry: undefined })
    },
    setRetry(retry: ComposerRetry) {
      edit({ retry })
    },
    setModel(model: PromptModel | undefined) {
      edit({ model })
      clearRetry()
    },
    setText(content: string) {
      edit({
        prompt: [{ type: "text", content, start: 0, end: content.length }, ...state().prompt.filter(isAttachment)],
        cursor: content.length,
        retry: undefined,
      })
    },
    addText(content: string) {
      const cursor = state().cursor ?? promptLength(state().prompt)
      edit({ prompt: insertText(state().prompt, cursor, content), cursor: cursor + content.length, retry: undefined })
    },
    addMention(mention: Mention, range?: { start: number; end: number }) {
      const text = promptText(state().prompt)
      const end = range?.end ?? state().cursor ?? text.length
      const start = range?.start ?? text.slice(0, end).lastIndexOf("@")
      const from = start < 0 ? end : start
      edit({ prompt: insertMention(state().prompt, from, end, mention), cursor: from + mention.content.length + 1 })
      clearRetry()
    },
    /** A mention at the end of the text, after a space: a file the panes add to the chat. */
    appendMention(mention: Mention) {
      const text = promptText(state().prompt)
      const gap = text && !/\s$/.test(text) ? " " : ""
      const prompt = gap ? insertText(state().prompt, text.length, gap) : state().prompt
      const end = text.length + gap.length
      edit({ prompt: insertMention(prompt, end, end, mention), cursor: end + mention.content.length + 1 })
      clearRetry()
    },
    /** Buff (#1146): an attachment with its mark at the caret, numbered with the others. */
    attach(part: Attachment, locale: BuffI18n.Locale) {
      const placed = attachMarked(state().prompt, state().cursor ?? promptLength(state().prompt), part, locale)
      edit({ prompt: placed.prompt, cursor: placed.cursor, retry: undefined })
    },
    /** The attachment and its mark in the text. */
    removeAttachment(id: string) {
      edit({ prompt: dropAttachment(state().prompt, id) })
      clearRetry()
    },
    context: {
      add(item: ContextItem) {
        const key = contextItemKey(item)
        if (state().context.items.some((entry) => entry.key === key)) return
        items((current) => [...current, { key, ...item }])
      },
      remove(key: string) {
        items((current) => current.filter((item) => item.key !== key))
      },
      removeComment(path: string, commentID: string) {
        items((current) =>
          current.filter((item) => !(item.type === "file" && item.path === path && item.commentID === commentID)),
        )
      },
      updateComment(path: string, commentID: string, next: Partial<FileContextItem>) {
        items((current) =>
          current.map((item) => {
            if (item.type !== "file" || item.path !== path || item.commentID !== commentID) return item
            const value = { ...item, ...next }
            return { ...value, key: contextItemKey(value) }
          }),
        )
      },
      replaceComments(next: FileContextItem[]) {
        items((current) => [
          ...current.filter((item) => !isCommentItem(item)),
          ...next.map((item) => ({ ...item, key: contextItemKey(item) })),
        ])
      },
    },
  }
  return draft
}

export type ComposerDraft = ReturnType<typeof createComposerDraft>

// The window's composer card (#584) drawn by the one chat composer (#1074): @buff/ui's
// ChatComposer around the window's own editor — the attachment strip over the text, the «+» menu,
// the work and permission modes and the model's chip with its panel from `choice`, then the
// "Steer / Queue" hint and the send button. React renders the frame; typing never re-renders it.

import { ChatComposer, SendButton, type SendMode } from "@buff/ui/react"
import type { ChatChoice } from "@buff/ui/chat-logic"
import { CornerDownLeft } from "lucide-react"
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react"
import { isAttachment } from "@opencode/app/react-reuse/composer-prompt-parts"
import type { ContextItem } from "@opencode/app/react-reuse/composer-schema"
import { shallowEqual, useStore } from "../../../react/use-store"
import { useI18n } from "../../../i18n/provider"
import type { Attachments } from "../attachments/attachments"
import { uploads } from "../attachments/uploads"
import type { ComposerController, ComposerDelivery } from "../editor/controller"
import { promptText } from "../draft/draft"
import { pressedMark } from "../editor/dom"
import { AttachmentStrip } from "./attachments"
import { AddMenu, AlternateDelivery, ExitShell } from "./controls"
import { EditorField } from "./editor-field"
import { Suggestions } from "./suggestions"
import { openAttachment } from "./preview"
import { useDialog } from "../../../dialog/dialogs"
import "../composer.css"

export type ComposerKeys = {
  attach: string[]
  attachShortcut: string
  alternate: string[]
  exitShell: string[]
}

export type ComposerViewProps = {
  controller: ComposerController
  attachments?: Attachments
  placeholder: string
  /** Sending is possible at all (a connection, a model). */
  available: boolean
  working: boolean
  queue?: { delivery(): ComposerDelivery; alternate(): ComposerDelivery | undefined; editing(): string | undefined }
  /** Buff (#972): opens «Подключения в этом чате». */
  onConnections?(): void
  /** What the chat runs with: the model, its thinking and context, the agent, the modes, the project. */
  choice: ChatChoice
  /** Beside «+»: the working subagents (#762). */
  beside?: ReactNode
  keys: ComposerKeys
  onStop(): void
  /** A context chip was removed or opened (the side panes follow). */
  onContextRemove?(item: ContextItem): void
  onContextOpen?(item: ContextItem): void
}

export function ComposerView(props: ComposerViewProps) {
  const dialog = useDialog()
  const controller = props.controller
  const draft = controller.draft
  const mode = useStore(controller.interaction, (state) => state.mode)
  const listId = useId()
  const activeContextID = useStore(controller.interaction, (state) => state.activeContextID)
  const empty = useStore(draft.store, (state) => promptText(state.prompt) === "")
  const attachments = useStore(draft.store, (state) => state.prompt.filter(isAttachment), shallowEqual)
  const comments = useStore(draft.store, (state) => state.context.items.filter((item) => !!item.comment?.trim()), shallowEqual)
  const pendingIDs = useStore(props.attachments?.pending ?? noPending, (ids) => ids)
  const inFlight = useStore(uploads.store, (list) => list.filter((item) => pendingIDs.includes(item.id)), shallowEqual)
  const submittable = useStore(draft.store, () => controller.canSubmit())
  const canSubmit = submittable && props.available && inFlight.length === 0
  const stopping = props.working && empty && attachments.length === 0 && comments.length === 0
  const shell = mode === "shell"
  const editor = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = editor.current
    if (!element) return
    return controller.mount(element)
  }, [controller])
  useEffect(() => {
    controller.setViewport(viewport.current)
    return () => controller.setViewport(null)
  }, [controller])
  useEffect(() => props.attachments?.mount(), [props.attachments])
  // #1201: a plain press on an attachment's mark in the text opens the attachment, as its chip does.
  useEffect(() => {
    const element = editor.current
    if (!element) return
    const down = { x: 0, y: 0 }
    const press = (event: PointerEvent) => Object.assign(down, { x: event.clientX, y: event.clientY })
    const open = (event: MouseEvent) => {
      const n = pressedMark(element, event.target, {
        moved: Math.hypot(event.clientX - down.x, event.clientY - down.y),
        selected: !(window.getSelection()?.isCollapsed ?? true),
      })
      const attachment = n === undefined ? undefined : draft.current().filter(isAttachment).find((part) => part.mark === n)
      if (attachment) openAttachment(dialog, draft, attachment)
    }
    element.addEventListener("pointerdown", press)
    element.addEventListener("click", open)
    return () => {
      element.removeEventListener("pointerdown", press)
      element.removeEventListener("click", open)
    }
  }, [dialog, draft])

  const alternate = props.queue && canSubmit ? (props.queue.editing() ? "steer" : props.queue.alternate()) : undefined
  const header = !shell && (attachments.length > 0 || inFlight.length > 0 || comments.length > 0) && (
    <AttachmentStrip
      attachments={attachments}
      uploads={inFlight}
      comments={comments}
      activeCommentID={activeContextID}
      onAttachmentClick={(attachment) => openAttachment(dialog, draft, attachment)}
      onAttachmentRemove={(attachment) => draft.removeAttachment(attachment.id)}
      onCommentClick={(comment) => {
        controller.dispatch({ type: "context.active", id: comment.key })
        props.onContextOpen?.(comment)
      }}
      onCommentRemove={(comment) => {
        props.onContextRemove?.(comment)
        draft.context.remove(comment.key)
      }}
    />
  )

  return (
    <div
      className="relative flex size-full flex-col"
      data-component="composer"
      onDragEnter={(event) => {
        event.preventDefault()
        controller.dispatch({ type: "drag.enter" })
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={() => controller.dispatch({ type: "drag.leave" })}
      onDrop={(event) => {
        event.preventDefault()
        controller.dispatch({ type: "drag.leave" })
        if (!props.attachments) return
        event.stopPropagation()
        void props.attachments.handleDrop(event.nativeEvent)
      }}
      // A press on the box's own padding puts the caret in the text.
      onClick={(event) => {
        if (event.target instanceof HTMLElement && event.target.classList.contains("ui-composer")) editor.current?.focus()
      }}
    >
      <input
        type="file"
        multiple
        hidden
        data-slot="composer-file-input"
        onChange={(event) => {
          const list = event.currentTarget.files
          if (list) void props.attachments?.addAll(Array.from(list))
          event.currentTarget.value = ""
        }}
      />
      <Suggestions controller={controller} listId={listId} />
      <ChatComposer
        // In shell mode the text is a command: nothing to pick for it.
        choice={shell ? {} : props.choice}
        className={shell ? "composer composer--shell" : "composer"}
        onSubmit={() => {
          if (canSubmit) controller.submit()
        }}
        header={header || undefined}
        input={
          <EditorField
            controller={controller}
            editor={editor}
            viewport={viewport}
            listId={listId}
            placeholder={props.placeholder}
            empty={empty}
          />
        }
        add={
          !shell && (
            <>
              <AddMenu
                keys={props.keys.attach}
                attachShortcut={props.keys.attachShortcut}
                onAttach={() => props.attachments?.pick(() => fileInput(editor.current)?.click())}
                onCommands={() => controller.dispatch({ type: "commands.open" })}
                onContext={() => controller.dispatch({ type: "context.open" })}
                onShell={() => controller.dispatch({ type: "mode.shell" })}
                {...(props.onConnections ? { onConnections: props.onConnections } : {})}
              />
              {props.beside}
            </>
          )
        }
        send={
          <>
            {!shell && alternate && (
              <AlternateDelivery delivery={alternate} keys={props.keys.alternate} onSubmit={() => controller.submit({ alternate: true })} />
            )}
            {shell && (
              <ExitShell
                keys={props.keys.exitShell}
                onExit={() => {
                  controller.dispatch({ type: "mode.normal" })
                  controller.restoreFocus()
                }}
              />
            )}
            <Send
              mode={stopping ? "stop" : props.working && props.queue?.delivery() === "queue" ? "queue" : "send"}
              shell={shell}
              disabled={!stopping && !canSubmit}
              onStop={props.onStop}
            />
          </>
        }
      />
    </div>
  )
}

/** The one round button: send (in shell mode — run), queue behind the running turn, or stop. */
function Send(props: { mode: SendMode; shell: boolean; disabled: boolean; onStop(): void }) {
  const i18n = useI18n()
  const label =
    props.mode === "stop"
      ? i18n.t("ui.promptInput.stop")
      : props.mode === "queue"
        ? i18n.t("ui.promptInput.queue")
        : i18n.t("ui.promptInput.send")
  return (
    <span data-action="composer-submit" className="contents">
      <SendButton
        mode={props.mode}
        label={label}
        disabled={props.disabled}
        {...(props.shell && props.mode !== "stop" ? { icon: CornerDownLeft } : {})}
        {...(props.mode === "stop" ? { onClick: props.onStop } : {})}
      />
    </span>
  )
}

function fileInput(editor: HTMLElement | null) {
  return editor?.closest(".relative")?.querySelector<HTMLInputElement>('[data-slot="composer-file-input"]')
}

// One empty list: a store's snapshot must be the same value until it changes.
const nothingPending: string[] = []
const noPending = { get: () => nothingPending, set: () => undefined, subscribe: () => () => undefined }

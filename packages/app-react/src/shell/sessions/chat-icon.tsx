// The person's own icon of a chat (#1241) in the window: the dialog that picks it, and the icon
// before the chat's name where the name is not a row of the chats' list — the tab, the heading.

import { ChatIconGlyph, ChatIconPicker, Dialog, DialogBody } from "@buff/ui/react"
import type { ChatIconChoices } from "@buff/ui/sidebar"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { useEffect, useState, type ReactNode } from "react"
import type { Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { useSessionMarks } from "../../home/marks"
import { useI18n } from "../../i18n/provider"
import { useMarkChange } from "./mark-change"

function ChatIconDialog(props: { server: Server; sessionID: string; title: string; onClose: () => void }) {
  const i18n = useI18n()
  const marks = useSessionMarks(props.server)
  const change = useMarkChange(props.server)
  // Every emoji and every icon with its words: they come with the dialog, not with the window.
  const [choices, setChoices] = useState<ChatIconChoices>()
  // As they were when the dialog opened (#1263): trying colours does not move them under the pointer.
  const [recent] = useState(() => BuffSessionMarks.recentIcons(marks))
  const locale = i18n.locale === "ru" ? "ru" : "en"
  useEffect(() => {
    const live = { current: true }
    void import("@buff/ui/chat-icon-choices").then((all) => {
      if (live.current) setChoices(all.chatIconChoices(locale))
    })
    return () => {
      live.current = false
    }
  }, [locale])
  return (
    <Dialog
      open
      size="sm"
      title={i18n.buff.t("Icon of the chat «{title}»", { title: props.title })}
      onOpenChange={(open) => !open && props.onClose()}
      closeLabel={i18n.t("common.close")}
    >
      <DialogBody>
        <div data-component="buff-chat-icon">
          <ChatIconPicker
            value={marks.icons?.[props.sessionID]}
            choices={choices}
            recent={recent}
            onPick={(icon, done) => {
              void change({ type: "icon", sessionID: props.sessionID, ...(icon ? { icon } : {}) })
              if (done) props.onClose()
            }}
          />
        </div>
      </DialogBody>
    </Dialog>
  )
}

/** «Сменить иконку»: opens the choice for a chat. */
export function useChangeChatIcon(server: Server) {
  const dialog = useDialog()
  return (sessionID: string, title: string) =>
    void dialog.show((close) => <ChatIconDialog server={server} sessionID={sessionID} title={title} onClose={close} />)
}

/** A chat's own icon, or what stands there without one. */
export function OwnChatIcon(props: { server: Server; sessionID: string; children?: ReactNode }) {
  const icon = useSessionMarks(props.server).icons?.[props.sessionID]
  if (!icon || icon.type === "none") return props.children
  return <ChatIconGlyph icon={icon} />
}

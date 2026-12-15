// Смена режима посреди длинного чата (#1145): поставщик модели заново читает весь разговор по
// полной цене. Перед сменой, которую начал человек, консоль предупреждает и предлагает новый чат.

import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { useClient } from "../../context/client"
import { useData } from "../../context/data"
import { useRoute } from "../../context/route"
import { DialogConfirm } from "../../ui/dialog-confirm"
import { useDialog } from "../../ui/dialog"
import { lastAssistantWithUsage } from "../../util/session"
import { t } from "./locale"

/** Обёртка смены режима: в длинном чате сначала спрашивает, в коротком переключает сразу. */
export function useLongChatSwitch() {
  const client = useClient()
  const data = useData()
  const route = useRoute()
  const dialog = useDialog()

  return async (change: () => void) => {
    if (route.data.type !== "session") return change()
    const session = data.session.get(route.data.sessionID)
    const last = session ? lastAssistantWithUsage(data.session.message.list(session.id), session.revert?.messageID) : undefined
    const tokens = BuffLongChat.contextTokens(last?.tokens)
    if (!session || tokens === 0) return change()
    const entries = await client.api.config.get({ location: session.location }).catch(() => [])
    const settings = BuffLongChat.settings(
      entries.flatMap((entry) => (entry.type === "document" ? [entry.info.experimental] : [])),
    )
    if (!BuffLongChat.long(tokens, settings)) return change()
    const words = BuffLongChat.switchWarning(t)
    dialog.replace(() => (
      <DialogConfirm
        title={words.title}
        message={words.text}
        label={{ confirm: words.newChat, secondary: words.switchAnyway, cancel: words.cancel }}
        onConfirm={() => route.navigate({ type: "home", location: session.location })}
        onSecondary={change}
      />
    ))
  }
}

// Смена режима посреди длинного чата (#1145): поставщик модели заново читает весь разговор по
// полной цене. Перед сменой, которую начал человек, окно предупреждает и предлагает начать новый чат.

import { ConfirmDialog } from "@buff/ui/react"
import type { ConfigEntry } from "@opencode/client/promise"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { useEffect, useState } from "react"
import type { Server } from "../../../core/servers"
import { useDialog } from "../../../dialog/dialogs"
import { useI18n } from "../../../i18n/provider"
import { useServerData } from "../../../react/core"

/** Настройки длинного чата из документов конфигурации сервера. */
export function longChatSettings(entries: readonly ConfigEntry[]): BuffLongChat.Settings {
  return BuffLongChat.settings(entries.flatMap((entry) => (entry.type === "document" ? [entry.info.experimental] : [])))
}

/**
 * Обёртка смены режима: в длинном чате сначала спрашивает — начать новый чат, всё равно
 * переключить или отменить; в коротком переключает сразу.
 */
export function useLongChatSwitch(props: { server: Server; sessionID?: string; newChat?: () => void }) {
  const t = useI18n().buff.t
  const dialog = useDialog()
  const [settings, setSettings] = useState<BuffLongChat.Settings>()
  useEffect(() => {
    let live = true
    void props.server
      .api()
      .config.get()
      .catch((): ConfigEntry[] => [])
      .then((entries) => live && setSettings(longChatSettings(entries)))
    return () => {
      live = false
    }
  }, [props.server])
  const tokens = useServerData(props.server, (state) => {
    const messages = props.sessionID ? state.session.message[props.sessionID] : undefined
    const last = messages?.findLast((item) => item.type === "assistant" && !!item.tokens)
    return last?.type === "assistant" ? BuffLongChat.contextTokens(last.tokens) : 0
  })
  const long = !!settings && BuffLongChat.long(tokens, settings)

  return (change: () => void) => {
    if (!long) return change()
    const words = BuffLongChat.switchWarning(t)
    dialog.show((close) => (
      <ConfirmDialog
        open
        title={words.title}
        message={words.text}
        confirmLabel={words.newChat}
        secondaryLabel={words.switchAnyway}
        cancelLabel={words.cancel}
        onConfirm={() => {
          close()
          props.newChat?.()
        }}
        onSecondary={() => {
          close()
          change()
        }}
        onCancel={close}
      />
    ))
  }
}

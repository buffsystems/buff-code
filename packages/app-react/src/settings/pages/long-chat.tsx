// Настройки → Экспериментальные (#1145): предупреждения длинного чата и сколько от сообщений
// человека сжатие сохраняет дословно. Пишутся в раздел `experimental` конфигурации сервера.
// #1157: что делать после перерыва — спрашивать или молча применять ответ, запомненный
// «больше не спрашивать»; «Спрашивать» возвращает вопрос.

import { Input } from "@buff/ui/react"
import type { ConfigEntry } from "@opencode/client/promise"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useId, useState } from "react"
import { useI18n } from "../../i18n/provider"
import { longChatSettings } from "../../session/composer/choice/long-chat"
import { showToast } from "../../shell/notifications/toast"
import { SelectRow, SettingsList, SettingsRow, SettingsSection, SwitchRow } from "../kit"
import { useSettingsScope } from "../scope"

type Patch = {
  long_chat_warnings?: boolean | null
  long_chat_tokens?: number | null
  long_chat_idle_minutes?: number | null
  long_chat_pause?: BuffLongChat.Answer | null
  compress_user_message_tokens?: number | null
}

export function LongChatSection() {
  const i18n = useI18n()
  const t = i18n.buff.t
  const { server } = useSettingsScope()
  const client = useQueryClient()
  const key = ["long-chat", server.key]
  const state = useQuery({
    queryKey: key,
    queryFn: () =>
      server
        .api()
        .config.get()
        .catch((): ConfigEntry[] => [])
        .then(longChatSettings),
  })
  const settings = state.data ?? BuffLongChat.DEFAULTS
  const write = (patch: Patch, next: BuffLongChat.Settings) => {
    client.setQueryData(key, next)
    void server
      .api()
      .config.update({ experimental: patch })
      .catch((error: unknown) => {
        client.setQueryData(key, settings)
        showToast({
          variant: "error",
          title: i18n.t("common.requestFailed"),
          description: error instanceof Error ? error.message : i18n.t("common.requestFailed"),
        })
      })
  }
  if (!state.data) return null
  return (
    <SettingsSection title={t("Long chat")}>
      <SettingsList>
        <SwitchRow
          action="settings-long-chat-warnings"
          title={t("Warn about costly continuations")}
          description={t(
            "Before continuing a long chat after a pause and before switching its mode: both make the assistant read the whole conversation again.",
          )}
          checked={settings.warnings}
          onChange={(value) => write({ long_chat_warnings: value ? null : false }, { ...settings, warnings: value })}
        />
        <SelectRow
          action="settings-long-chat-pause"
          title={t("After a pause in a long chat")}
          description={t("«Don’t ask again» in the question puts its answer here; «Ask» brings the question back.")}
          value={settings.pause}
          options={[
            { value: "ask", label: t("Ask") },
            { value: BuffLongChat.COMPRESS, label: t("Shorten") },
            { value: BuffLongChat.CONTINUE, label: t("Keep going as is") },
          ]}
          onChange={(value) =>
            write({ long_chat_pause: value === "ask" ? null : value }, { ...settings, pause: value })
          }
        />
        <NumberRow
          action="settings-long-chat-tokens"
          title={t("A chat is long from, tokens")}
          value={settings.tokens}
          fallback={BuffLongChat.DEFAULTS.tokens}
          onApply={(value) => write({ long_chat_tokens: value }, { ...settings, tokens: value ?? BuffLongChat.DEFAULTS.tokens })}
        />
        <NumberRow
          action="settings-long-chat-idle"
          title={t("A pause from, minutes")}
          value={settings.idleMinutes}
          fallback={BuffLongChat.DEFAULTS.idleMinutes}
          onApply={(value) =>
            write({ long_chat_idle_minutes: value }, { ...settings, idleMinutes: value ?? BuffLongChat.DEFAULTS.idleMinutes })
          }
        />
        <NumberRow
          action="settings-compress-user-message"
          title={t("Kept word for word of each of your messages when shortening, tokens")}
          value={settings.userMessageTokens}
          fallback={BuffLongChat.DEFAULTS.userMessageTokens}
          onApply={(value) =>
            write(
              { compress_user_message_tokens: value },
              { ...settings, userMessageTokens: value ?? BuffLongChat.DEFAULTS.userMessageTokens },
            )
          }
        />
      </SettingsList>
    </SettingsSection>
  )
}

/** A whole number; empty — back to the default (the key leaves the config). Enter or leaving applies. */
function NumberRow(props: {
  action: string
  title: string
  value: number
  fallback: number
  onApply(value: number | null): void
}) {
  const id = useId()
  const [text, setText] = useState(String(props.value))
  const parsed = text.trim() === "" ? null : /^\d+$/.test(text.trim()) ? Number(text.trim()) : undefined
  const apply = () => {
    if (parsed === undefined || parsed === props.value) return
    props.onApply(parsed === props.fallback ? null : parsed)
  }
  return (
    <SettingsRow title={<label htmlFor={id}>{props.title}</label>}>
      <Input
        id={id}
        className="settings-font-input"
        data-action={props.action}
        inputMode="numeric"
        value={text}
        placeholder={String(props.fallback)}
        aria-invalid={parsed === undefined}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={apply}
        onKeyDown={(event) => {
          if (event.key === "Enter") apply()
        }}
      />
    </SettingsRow>
  )
}

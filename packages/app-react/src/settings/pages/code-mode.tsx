// Настройки → Экспериментальные (#1142): включён — чтение, поиск, команды и правки файлов модель
// делает только из программ режима кода; выключен — доступны оба способа, выбирает модель.

import type { ConfigEntry } from "@opencode/client/promise"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useI18n } from "../../i18n/provider"
import { showToast } from "../../shell/notifications/toast"
import { SettingsList, SettingsSection, SwitchRow } from "../kit"
import { useSettingsScope } from "../scope"
import { codeModeOnly } from "./code-mode-model"

export function CodeModeOnlySection() {
  const i18n = useI18n()
  const t = i18n.buff.t
  const { server } = useSettingsScope()
  const client = useQueryClient()
  const key = ["code-mode-only", server.key]
  const state = useQuery({
    queryKey: key,
    queryFn: () =>
      server
        .api()
        .config.get()
        .catch((): ConfigEntry[] => [])
        .then(codeModeOnly),
  })
  const write = (value: boolean) => {
    client.setQueryData(key, value)
    void server
      .api()
      .config.update({ experimental: { code_mode_only: value ? true : null } })
      .catch((error: unknown) => {
        client.setQueryData(key, !value)
        showToast({
          variant: "error",
          title: i18n.t("common.requestFailed"),
          description: error instanceof Error ? error.message : i18n.t("common.requestFailed"),
        })
      })
  }
  return (
    <SettingsSection>
      <SettingsList>
        <SwitchRow
          action="settings-code-mode-only"
          title={t("Code mode only for built-in tools")}
          description={t(
            "On: the model reads, searches, runs commands and edits files only from code mode programs. Off: both ways are available and the model chooses.",
          )}
          checked={state.data ?? false}
          onChange={write}
        />
      </SettingsList>
    </SettingsSection>
  )
}

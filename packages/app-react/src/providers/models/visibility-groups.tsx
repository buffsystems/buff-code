// Which models show in the pickers (#584): the models of the connected providers in folding
// provider groups with a switch per model (and, in the Manage dialog, per provider). Shared by the
// Models settings page and the «Manage models» dialog, as the Solid window's two copies were.
// A model whose provider sends no context window says so, and the person names it here (#1143).

import "../providers.css"
import { Button, Switch } from "@buff/ui/react"
import { BUFF_ACCOUNT, BUFF_PROVIDER } from "@opencode/app/react-reuse/buff-providers"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { BuffContextWindow } from "@opencode/schema/buff-context-window"
import { BuffModelPrefs } from "@opencode/schema/buff-model-prefs"
import { BuffProvider } from "@opencode/schema/buff-provider"
import { ChevronDown, ChevronRight } from "lucide-react"
import { useMemo } from "react"
import type { Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { useI18n } from "../../i18n/provider"
import { askContextLimit } from "../../session/composer/context-limit-dialog"
import { at } from "../../buff/settings/rpc"
import { showToast } from "../../shell/notifications/toast"
import { usePlatform } from "../../platform/context"
import { useStore } from "../../react/use-store"
import { SettingsList, SettingsRow, SettingSwitch } from "../../settings/kit"
import { ProviderIcon } from "../provider-icon"
import { groupModels, modelKey, type CatalogModel } from "./catalog"
import { RefreshModels, useModelListActions } from "./list-actions"
import { modelPreferences } from "./preferences"

export function ModelVisibilityGroups(props: {
  server: Server
  directory?: string
  models: CatalogModel[]
  /** The connected providers: one with no models yet has not sent its list, and the page says so. */
  connected: { id: string; name: string }[]
  ready: boolean
  filter: string
  collapsed: Record<string, boolean>
  onCollapse: (provider: string, collapsed: boolean) => void
  /** A switch for the whole provider beside its group's title. */
  providerSwitch?: boolean
}) {
  const i18n = useI18n()
  const t = i18n.buff.t
  const dialog = useDialog()
  const prefs = modelPreferences(usePlatform().storage)
  const lists = useModelListActions(props.server, props.directory)
  // The window of a model its provider names none for; the server writes it to the person's settings.
  const nameWindow = async (model: CatalogModel) => {
    const context = await askContextLimit(dialog, { initial: 0 })
    if (context === undefined) return
    await props.server
      .api()
      .rpc(BuffProvider.Rpc)
      .window({ providerID: model.provider.id, modelID: model.id, context }, at(props.directory))
      .catch((error: unknown) =>
        showToast({
          variant: "error",
          title: i18n.t("common.requestFailed"),
          description: error instanceof Error ? error.message : i18n.t("common.requestFailed"),
        }),
      )
  }
  const choices = useStore(prefs.store, (state) => state.user)
  const groups = useMemo(() => groupModels(props.models, props.filter), [props.models, props.filter])
  const visible = (model: CatalogModel) =>
    BuffModelPrefs.visible(
      choices.find((item) => item.providerID === model.provider.id && item.modelID === model.id)?.visibility,
    )
  const searching = props.filter.length > 0
  const empty = props.connected.filter((provider) => !props.models.some((model) => model.provider.id === provider.id))
  // A provider that gives no list: its models are typed by hand (#1143).
  const typing = empty.filter((provider) => lists.manual.has(provider.id))
  // A provider that has never answered has no list to show; it comes in the background.
  const waiting = empty.filter((provider) => !lists.manual.has(provider.id))
  const notice = !searching && (typing.length > 0 || waiting.length > 0) && (
    <>
      {typing.map((provider) => (
        <div key={provider.id} className="settings-status flex items-center gap-2" data-slot="models-typed">
          <span>{t("{provider} gives no list: enter its models by hand.", { provider: provider.name })}</span>
          <Button size="sm" variant="ghost" data-action="add-model" onClick={() => void lists.add(dialog, provider)}>
            {t("Add model")}
          </Button>
        </div>
      ))}
      {waiting.length > 0 && (
        <div className="settings-status" data-slot="models-waiting">
          {t("No list of models yet from {providers}: it comes as soon as the provider answers.", {
            providers: waiting.map((provider) => provider.name).join(", "),
          })}
        </div>
      )}
    </>
  )

  if (!props.ready)
    return (
      <div className="settings-status">
        {i18n.t("common.loading")}
        {i18n.t("common.loading.ellipsis")}
      </div>
    )
  if (groups.length === 0)
    return (
      <>
        {notice}
        <div className="settings-status">
          <span>{i18n.t("dialog.model.empty")}</span>
          {props.filter && <span className="text-foreground">&quot;{props.filter}&quot;</span>}
        </div>
      </>
    )
  return (
    <>
      {notice}
      {groups.map((group) => {
        const expanded = searching || !props.collapsed[group.provider]
        const all = props.models.filter((model) => model.provider.id === group.provider)
        return (
          <section
            key={group.provider}
            className="settings-section"
            data-component="settings-models-provider"
            data-expanded={expanded ? "" : undefined}
          >
            <h3 className="settings-section-title flex items-center justify-between gap-2">
              <button
                type="button"
                className="settings-models-group-trigger"
                aria-expanded={expanded}
                disabled={searching}
                onClick={() => props.onCollapse(group.provider, expanded)}
              >
                {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                <ProviderIcon id={group.provider} />
                <span>{group.name}</span>
                {group.provider === BuffClaudeCode.PROVIDER && (
                  <span className="ui-hint font-normal" data-slot="claude-code-note" title={t(BuffClaudeCode.NOTE)}>
                    {t(BuffClaudeCode.TAG)}
                  </span>
                )}
              </button>
              <span className="flex items-center gap-2">
                {lists.manual.has(group.provider) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-action="add-model"
                    onClick={() => void lists.add(dialog, { id: group.provider, name: group.name })}
                  >
                    {t("Add model")}
                  </Button>
                ) : (
                  // Buff's own models come with the sign-in, not from a list a person refreshes;
                  // Claude Code names its models itself (#1174).
                  group.provider !== BUFF_PROVIDER &&
                  group.provider !== BUFF_ACCOUNT &&
                  group.provider !== BuffClaudeCode.PROVIDER && (
                    <RefreshModels actions={lists} providerID={group.provider} />
                  )
                )}
                {props.providerSwitch && (
                  <Switch
                    className="me-6"
                    aria-label={group.name}
                    checked={all.every(visible)}
                    onCheckedChange={(checked) =>
                      all.forEach((model) =>
                        prefs.setVisibility({ providerID: model.provider.id, modelID: model.id }, checked),
                      )
                    }
                  />
                )}
              </span>
            </h3>
            {expanded && (
              <SettingsList variant="catalog">
                {group.items.map((model) => {
                  const key = { providerID: model.provider.id, modelID: model.id }
                  return (
                    <SettingsRow
                      key={modelKey(key)}
                      title={model.name}
                      description={
                        model.limit.assumed ? BuffContextWindow.label(0, model.limit.context, t, true) : undefined
                      }
                    >
                      {lists.manual.has(model.provider.id) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-action="remove-model"
                          onClick={() => void lists.remove(model.provider.id, model.id)}
                        >
                          {t("Remove")}
                        </Button>
                      )}
                      {model.limit.assumed && (
                        <Button size="sm" variant="ghost" onClick={() => void nameWindow(model)}>
                          {t("Set the window")}
                        </Button>
                      )}
                      <SettingSwitch
                        label={model.name}
                        checked={visible(model)}
                        onChange={(checked) => prefs.setVisibility(key, checked)}
                      />
                    </SettingsRow>
                  )
                })}
              </SettingsList>
            )}
          </section>
        )
      })}
    </>
  )
}

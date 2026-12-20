// Choosing the model (#584), ported from the Solid window's model selector: a searchable list of
// the connected models grouped by provider, in a dialog from the "model.choose" command (and the
// composer's chip when the person lists none). The chip's own panel is the one composer's (#1074).

import {
  Button,
  CommandList,
  Dialog,
  DialogBody,
  type CommandItem,
} from "@buff/ui/react"
import { popularProviders } from "@opencode/app/react-reuse/provider-order"
import { matchesModelSearch } from "@opencode/app/react-reuse/model-search"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { SlidersHorizontal } from "lucide-react"
import { showToast } from "../../../shell/notifications/toast"
import { useI18n } from "../../../i18n/provider"
import type { CatalogModel } from "../../../providers/models/catalog"
import type { ModelSelectionHandle } from "./use-selection"

const isFree = (model: CatalogModel) => model.provider.id === "opencode" && (!model.cost || model.cost.input === 0)
const keyOf = (model: CatalogModel) => `${model.provider.id}:${model.id}`

/** The listed models in picker order: providers by popularity then name, models by name. */
export function pickerModels(models: CatalogModel[]) {
  const rank = (id: string) => {
    const index = popularProviders.indexOf(id)
    return index < 0 ? popularProviders.length : index
  }
  return models.toSorted(
    (a, b) =>
      rank(a.provider.id) - rank(b.provider.id) ||
      a.provider.name.localeCompare(b.provider.name) ||
      a.name.localeCompare(b.name),
  )
}

/** `only` narrows the list (Buff, #757: models that read the files a turn failed on). */
type ListProps = {
  handle: ModelSelectionHandle
  onSelected(): void
  autoFocus?: boolean
  only?: (model: CatalogModel) => boolean
  onChosen?: (model: { providerID: string; modelID: string }) => void
}

/**
 * The connected providers have models but the person switched them all off (#1143): the picker says
 * so and leads to Settings → Models rather than look empty.
 */
function NoneSwitchedOn(props: { onSettings?: () => void }) {
  const t = useI18n().buff.t
  return (
    <div className="composer-model-picker__none" data-slot="models-none-on">
      <p>{t("All your models are switched off. Switch on the ones you need in Settings → Models.")}</p>
      {props.onSettings && (
        <Button size="sm" data-action="models-open-settings" onClick={props.onSettings}>
          {t("Open Settings → Models")}
        </Button>
      )}
    </div>
  )
}

function ModelList(props: ListProps & { onSettings?: () => void }) {
  const i18n = useI18n()
  const selection = props.handle.selection
  if (!props.only && selection.listed.length === 0 && selection.all.length > 0)
    return <NoneSwitchedOn onSettings={props.onSettings} />
  // A narrowed list looks through every connected model: the one that reads the files may be hidden.
  const models = pickerModels(props.only ? selection.all.filter(props.only) : selection.listed)
  // Claude Code's models run through its program on this computer (#1174): the row says how.
  const claudeHint = (model: CatalogModel) =>
    model.provider.id === BuffClaudeCode.PROVIDER
      ? i18n.buff.t(
          props.handle.refused({ providerID: model.provider.id, modelID: model.id })
            ? BuffClaudeCode.NEW_CHAT_ONLY
            : BuffClaudeCode.TAG,
        )
      : undefined
  const items: CommandItem[] = models.map((model) => ({
    value: keyOf(model),
    label: model.name,
    group: model.provider.name,
    keywords: [model.id, model.provider.name],
    hint: claudeHint(model) ?? (isFree(model) ? i18n.t("model.tag.free") : model.latest ? i18n.t("model.tag.latest") : undefined),
  }))
  const current = selection.model ? keyOf(selection.model) : undefined
  // The server cannot hand a started chat to Claude Code (#1174): the row says so and stays unpicked.
  const refused = (model: CatalogModel) => props.handle.refused({ providerID: model.provider.id, modelID: model.id })
  return (
    <CommandList
      items={items}
      label={i18n.t("dialog.model.search.placeholder")}
      placeholder={i18n.t("dialog.model.search.placeholder")}
      emptyText={i18n.t("dialog.model.empty")}
      current={current}
      autoFocus={props.autoFocus}
      filter={(item, query) => matchesModelSearch(query, [item.label, ...(item.keywords ?? [])])}
      onSelect={(item) => {
        const model = models.find((entry) => keyOf(entry) === item.value)
        if (!model) return
        if (refused(model)) {
          showToast({ title: i18n.buff.t(BuffClaudeCode.SWITCH_REFUSED) })
          return
        }
        props.onSelected()
        props.handle.setModel({ providerID: model.provider.id, modelID: model.id }, { recent: true })
        props.onChosen?.({ providerID: model.provider.id, modelID: model.id })
      }}
    />
  )
}

function ManageButton(props: { onClick(): void }) {
  const i18n = useI18n()
  return (
    <button type="button" className="composer-model-picker__manage" data-action="model-manage" onClick={props.onClick}>
      <SlidersHorizontal aria-hidden className="size-3.5" />
      <span>{i18n.t("dialog.model.manage")}</span>
    </button>
  )
}

/** The "model.choose" command's dialog. */
export function ModelDialog(props: {
  handle: ModelSelectionHandle
  onClose(): void
  onManage(): void
  /** Settings → Models, where models are switched on (#1143). */
  onSettings?(): void
  title?: string
  only?: ListProps["only"]
  onChosen?: ListProps["onChosen"]
}) {
  const i18n = useI18n()
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()} title={props.title ?? i18n.t("dialog.model.select.title")} closeLabel={i18n.t("common.close")}>
      <DialogBody>
        <ModelList
          handle={props.handle}
          onSelected={props.onClose}
          autoFocus
          only={props.only}
          onChosen={props.onChosen}
          onSettings={
            props.onSettings &&
            (() => {
              props.onClose()
              props.onSettings?.()
            })
          }
        />
        <ManageButton
          onClick={() => {
            props.onClose()
            props.onManage()
          }}
        />
      </DialogBody>
    </Dialog>
  )
}

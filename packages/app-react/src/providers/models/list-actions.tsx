// A provider's model list asked for now, and the providers whose models are typed by hand (#1143):
// «Refresh models» beside a connected provider in Settings → Providers and beside each group in
// Settings → Models, with its progress and then the models it has or why the list did not come.

import { Button } from "@buff/ui/react"
import { BuffModelLists } from "@opencode/schema/buff-model-lists"
import { BuffProvider } from "@opencode/schema/buff-provider"
import { RefreshCw } from "lucide-react"
import { useEffect, useState } from "react"
import { at } from "../../buff/settings/rpc"
import type { Server } from "../../core/servers"
import type { DialogStack } from "../../dialog/dialogs"
import { useI18n } from "../../i18n/provider"
import { showToast } from "../../shell/notifications/toast"
import { askModelID } from "./typed-model-dialog"

type Status = { busy: true } | { busy: false; result: BuffModelLists.Refreshed }

export type ModelListActions = ReturnType<typeof useModelListActions>

export function useModelListActions(server: Server, directory: string | undefined) {
  const i18n = useI18n()
  const [status, setStatus] = useState<Record<string, Status>>({})
  const [manual, setManual] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    // A server without the RPC (an older service) names none: nothing is offered for typing.
    void server
      .api()
      .rpc(BuffModelLists.Rpc)
      .manual({}, at(directory))
      .then((ids) => setManual(new Set(ids)))
      .catch(() => undefined)
  }, [server, directory])
  const settle = (providerID: string, result: BuffModelLists.Refreshed) =>
    setStatus((current) => ({ ...current, [providerID]: { busy: false, result } }))
  const refresh = (providerID: string) => {
    setStatus((current) => ({ ...current, [providerID]: { busy: true } }))
    void server
      .api()
      .rpc(BuffModelLists.Rpc)
      .refresh({ providerID }, at(directory))
      .then(
        (result) => settle(providerID, result),
        (error: unknown) =>
          settle(providerID, { error: error instanceof Error ? error.message : i18n.t("common.requestFailed") }),
      )
  }
  const typed = (providerID: string, modelID: string, present: boolean) =>
    server
      .api()
      .rpc(BuffProvider.Rpc)
      .typed({ providerID, modelID, present }, at(directory))
      .catch((error: unknown) =>
        showToast({
          variant: "error",
          title: i18n.t("common.requestFailed"),
          description: error instanceof Error ? error.message : i18n.t("common.requestFailed"),
        }),
      )
  const add = async (dialog: DialogStack, provider: { id: string; name: string }) => {
    const modelID = await askModelID(dialog, provider.name)
    if (modelID) await typed(provider.id, modelID, true)
  }
  return {
    status,
    manual,
    refresh,
    add,
    remove: (providerID: string, modelID: string) => typed(providerID, modelID, false),
  }
}

/** What came of the last «Refresh models»: the models the provider has, or why the list did not come. */
export function RefreshModelsResult(props: { actions: ModelListActions; providerID: string }) {
  const t = useI18n().buff.t
  const status = props.actions.status[props.providerID]
  const result = status && !status.busy ? status.result : undefined
  if (!result) return null
  return (
    <span className={"error" in result ? "ui-hint text-destructive" : "ui-hint"} data-slot="refresh-models-result">
      {"error" in result ? result.error : t("Models: {count}", { count: result.models })}
    </span>
  )
}

/** «Refresh models», showing while it asks. */
export function RefreshModelsButton(props: { actions: ModelListActions; providerID: string }) {
  const t = useI18n().buff.t
  const busy = props.actions.status[props.providerID]?.busy === true
  return (
    <Button
      size="sm"
      variant="ghost"
      leadingIcon={RefreshCw}
      disabled={busy}
      data-action="refresh-models"
      onClick={() => props.actions.refresh(props.providerID)}
    >
      {busy ? t("Refreshing…") : t("Refresh models")}
    </Button>
  )
}

/** The button with what came of it beside it, where there is room (a group's title). */
export function RefreshModels(props: { actions: ModelListActions; providerID: string }) {
  return (
    <span className="inline-flex items-center gap-2" data-component="refresh-models">
      <RefreshModelsResult {...props} />
      <RefreshModelsButton {...props} />
    </span>
  )
}

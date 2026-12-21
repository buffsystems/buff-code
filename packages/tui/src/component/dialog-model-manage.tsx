import { createMemo, createSignal, onMount } from "solid-js"
import { BuffModelPrefs } from "@opencode/schema/buff-model-prefs"
import { failureMessage } from "@opencode/schema/buff-failure"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { useLocation } from "../context/location"
import { useTheme } from "../context/theme"
import { DialogSelect } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { t } from "../feature-plugins/buff/locale"

/**
 * Buff (#1203): which models the pickers offer, as «Manage models» in the window — one by one or a
 * whole provider. The service keeps the choices, so the window and the phone show the same.
 */
export function DialogModelManage() {
  const client = useClient()
  const data = useData()
  const location = useLocation()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const at = () => ({ location: location.ref })
  const rpc = () => client.api.rpc(BuffModelPrefs.Rpc)
  const [choices, setChoices] = createSignal<readonly BuffModelPrefs.Choice[]>([])
  const [highlighted, setHighlighted] = createSignal<BuffModelPrefs.Candidate>()

  const read = () =>
    rpc()
      .prefs({}, at())
      .then((prefs) => setChoices(prefs.user))
  const failed = (cause: unknown) =>
    toast.show({ variant: "error", message: failureMessage(cause, t("Could not save.")) })
  onMount(() => void read().catch(failed))

  const names = createMemo(
    () => new Map((data.location.provider.list(location.ref) ?? []).map((item) => [item.id as string, item.name])),
  )
  const nameOf = (providerID: string) => names().get(providerID) ?? providerID
  const models = createMemo(() =>
    (data.location.model.list(location.ref) ?? [])
      .filter((model) => model.status !== "deprecated")
      .toSorted(
        (a, b) => nameOf(a.providerID).localeCompare(nameOf(b.providerID)) || a.name.localeCompare(b.name),
      ),
  )
  const chosen = createMemo(() => new Map(choices().map((choice) => [BuffModelPrefs.key(choice), choice.visibility])))
  const shown = (model: BuffModelPrefs.Candidate) => BuffModelPrefs.visible(chosen().get(BuffModelPrefs.key(model)))

  const options = createMemo(() =>
    models().map((model) => {
      const value = { providerID: model.providerID as string, modelID: model.id as string }
      return {
        value,
        title: model.name,
        category: nameOf(model.providerID),
        footer: shown(value) ? t("shown ✓") : t("hidden"),
        footerColor: shown(value) ? theme.text.feedback.success.base : theme.text.muted,
      }
    }),
  )
  const siblings = createMemo(() => {
    const providerID = highlighted()?.providerID ?? options()[0]?.value.providerID
    return options()
      .map((option) => option.value)
      .filter((model) => model.providerID === providerID)
  })

  // The list answers at once; the service's own list comes back if it could not keep the choice.
  function choose(picked: readonly BuffModelPrefs.Candidate[], visible: boolean) {
    const now = Date.now()
    const user = picked.map((model) => ({
      ...model,
      visibility: visible ? ("show" as const) : ("hide" as const),
      at: now,
    }))
    setChoices((current) => BuffModelPrefs.merge(current, user))
    void rpc()
      .setPrefs({ user }, at())
      .catch((cause: unknown) => {
        failed(cause)
        return read().catch(() => undefined)
      })
  }

  return (
    <DialogSelect<BuffModelPrefs.Candidate>
      title={t("Manage models")}
      options={options()}
      preserveSelection
      onMove={(option) => setHighlighted(option.value)}
      onSelect={(option) => choose([option.value], !shown(option.value))}
      actions={[
        {
          command: "model.manage.toggle",
          title: t("show or hide"),
          onTrigger: (option) => choose([option.value], !shown(option.value)),
        },
        {
          command: "model.manage.provider",
          title: siblings().every(shown) ? t("hide the whole provider") : t("show the whole provider"),
          selection: "none",
          hidden: siblings().length === 0,
          onTrigger: () => choose(siblings(), !siblings().every(shown)),
        },
      ]}
    />
  )
}

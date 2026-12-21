import { createMemo, createResource, createSignal } from "solid-js"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { BuffModelLists } from "@opencode/schema/buff-model-lists"
import { BuffModelPrefs } from "@opencode/schema/buff-model-prefs"
import { BuffProvider } from "@opencode/schema/buff-provider"
import { failureMessage } from "@opencode/schema/buff-failure"
import { useClient } from "../context/client"
import { createDialogApi } from "../plugin/api"
import { useToast } from "../ui/toast"
import { useLocal } from "../context/local"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { DialogIntegration } from "./dialog-integration"
import { DialogModelManage } from "./dialog-model-manage"
import * as fuzzysort from "fuzzysort"
import { useConnected } from "./use-connected"
import { useData } from "../context/data"
import { modelPreferenceKey } from "../model-preference"
import { useLocation } from "../context/location"
import { useRoute } from "../context/route"
import { claudeCodeStatus } from "../feature-plugins/buff/claude-code"
import { useTheme } from "../context/theme"
import { t } from "../feature-plugins/buff/locale"

export function DialogModel(props: {
  providerID?: string
  /** Buff (#562): после выбора — например, проверить модель нового подключения. */
  onSelected?: (model: { providerID: string; modelID: string }) => void
}) {
  const local = useLocal()
  const data = useData()
  const dialog = useDialog()
  const location = useLocation()
  const theme = useTheme().surface("dialog")
  const client = useClient()
  const toast = useToast()
  const at = () => ({ location: location.ref })
  // Providers that give no list: their models are typed by hand (#1143). An older service names none.
  const [manual] = createResource(() =>
    client.api
      .rpc(BuffModelLists.Rpc)
      .manual({}, at())
      .then((ids) => new Set(ids))
      .catch(() => new Set<string>()),
  )
  // Models the person switched off in the window (#1143): the service keeps the window's choices.
  const [choices] = createResource(() =>
    client.api
      .rpc(BuffModelPrefs.Rpc)
      .prefs({}, at())
      .then((prefs) => prefs.user)
      .catch(() => []),
  )
  // The provider of the highlighted model, for «Refresh models».
  const [highlighted, setHighlighted] = createSignal<string>()
  const [query, setQuery] = createSignal("")
  const favoritePriority = new Set(local.model.favorite().map(modelPreferenceKey))

  const connected = useConnected()
  // Buff (#1174): Claude Code keeps the conversation itself — a chat started with another model
  // cannot be handed to it. The row says so, and picking it explains instead of switching.
  const route = useRoute()
  const claudeRefused = createMemo(() => {
    if (route.data.type !== "session") return false
    const messages = data.session.message.list(route.data.sessionID) ?? []
    return BuffClaudeCode.switchRefused({
      current: data.session.get(route.data.sessionID)?.model?.providerID,
      target: BuffClaudeCode.PROVIDER,
      started: messages.some((message) => message.type === "user"),
      resumable: BuffClaudeCode.resumable(messages),
    })
  })
  const providerLabel = (id: string, name: string | undefined) =>
    BuffClaudeCode.modelHint({ id, name: name ?? id }, claudeRefused(), t, claudeCodeStatus()?.state === "signed-out")
  const providers = createMemo(
    () => new Map((data.location.provider.list(location.ref) ?? []).map((item) => [item.id, item])),
  )
  const all = createMemo(() => data.location.model.list(location.ref) ?? [])
  // Every model is on unless switched off; the model in force stays listed (#1143).
  const models = createMemo(() => {
    const current = local.model.current()
    return BuffModelPrefs.filter(
      all().map((model) => ({ providerID: model.providerID, modelID: model.id, model })),
      choices() ?? [],
      current && { providerID: current.providerID, modelID: current.modelID },
    ).map((item) => item.model)
  })

  const showExtra = createMemo(() => connected() && !props.providerID)

  const options = createMemo(() => {
    const needle = query().trim()
    const showSections = showExtra() && needle.length === 0
    const favorites = connected() ? local.model.favorite() : []
    const recents = local.model.recent()

    function toOptions(items: typeof favorites, category: string) {
      if (!showSections) return []
      return items.flatMap((item) => {
        const model = models().find((model) => model.providerID === item.providerID && model.id === item.modelID)
        if (!model) return []
        const provider = providers().get(model.providerID)
        return [
          {
            key: item,
            value: { providerID: model.providerID, modelID: model.id },
            title: model.name,
            releaseDate: model.time.released,
            description: providerLabel(model.providerID, provider?.name),
            category,
            footer: free(model) ? t("Free") : undefined,
            onSelect: () => {
              onSelect(model.providerID, model.id)
            },
          },
        ]
      })
    }

    const favoriteOptions = toOptions(favorites, t("Favorites"))
    const recentOptions = toOptions(
      recents.filter(
        (item) => !favorites.some((fav) => fav.providerID === item.providerID && fav.modelID === item.modelID),
      ),
      t("Recent"),
    )

    const modelOptions = sortModelOptions(
      models()
        .filter((model) => model.status !== "deprecated")
        .filter((model) => (props.providerID ? model.providerID === props.providerID : true))
        .map((model) => {
          const provider = providers().get(model.providerID)
          const key = modelPreferenceKey({ providerID: model.providerID, modelID: model.id })
          const favorite = favorites.some((item) => modelPreferenceKey(item) === key)
          return {
            value: { providerID: model.providerID, modelID: model.id },
            providerID: model.providerID,
            providerName: provider?.name ?? model.providerID,
            title: model.name,
            releaseDate: model.time.released,
            description: favorite ? t("(Favorite)") : undefined,
            category: connected() ? providerLabel(model.providerID, provider?.name) : undefined,
            footer: free(model) ? t("Free") : undefined,
            onSelect() {
              onSelect(model.providerID, model.id)
            },
          }
        })
        .filter((option) => {
          if (!showSections) return true
          if (
            favorites.some(
              (item) => item.providerID === option.value.providerID && item.modelID === option.value.modelID,
            )
          )
            return false
          if (
            recents.some((item) => item.providerID === option.value.providerID && item.modelID === option.value.modelID)
          )
            return false
          return true
        }),
      connected(),
    )

    if (needle) {
      return prioritizeFavorites(
        sortModelOptions(
          fuzzysort.go(needle, modelOptions, { keys: ["title", "category"] }).map((item) => item.obj),
          false,
        ),
        favoritePriority,
      )
    }

    return [...favoriteOptions, ...recentOptions, ...modelOptions]
  })

  // Providers with no models (#1143): a list not arrived yet comes once they answer; one that gives no list
  // takes its models by hand.
  const empty = createMemo(() =>
    [...providers().values()].filter(
      (item) =>
        (!props.providerID || item.id === props.providerID) && !all().some((model) => model.providerID === item.id),
    ),
  )
  const waiting = createMemo(() => empty().filter((item) => !manual()?.has(item.id)))
  const typing = createMemo(() => empty().filter((item) => manual()?.has(item.id)))
  const typable = createMemo(() => [...providers().values()].filter((item) => manual()?.has(item.id)))

  /** «Refresh models»: the highlighted model's provider asked now; what came of it in a toast. */
  async function refresh() {
    const providerID = highlighted() ?? props.providerID ?? waiting()[0]?.id
    if (!providerID) return
    const name = providers().get(providerID)?.name ?? providerID
    toast.show({ variant: "info", message: `${name}: ${t("Refreshing…")}` })
    const result = await client.api
      .rpc(BuffModelLists.Rpc)
      .refresh({ providerID }, at())
      .catch((cause: unknown) => ({ error: failureMessage(cause, t("Could not refresh.")) }))
    if ("error" in result) return toast.show({ variant: "error", title: name, message: result.error })
    toast.show({ variant: "success", title: name, message: t("Models: {count}", { count: result.models }) })
  }

  /** «Add model»: a model typed by hand for a provider that gives no list. */
  async function add() {
    const api = createDialogApi(dialog, (render) => render())
    const choices = typable()
    const current = highlighted()
    const providerID =
      choices.find((item) => item.id === (props.providerID ?? current))?.id ??
      (choices.length === 1
        ? choices[0]!.id
        : await api.select({
            title: t("Add model"),
            options: choices.map((item) => ({ title: item.name, value: item.id })),
          }))
    if (!providerID) return
    const name = providers().get(providerID)?.name ?? providerID
    const typed = (
      await api.prompt({
        title: t("Add a model to {provider}", { provider: name }),
        description: t("This provider gives no list: name the model exactly as the provider does."),
        placeholder: t("Model ID"),
      })
    )?.trim()
    if (!typed) return
    await client.api
      .rpc(BuffProvider.Rpc)
      .typed({ providerID, modelID: typed, present: true }, at())
      .then(
        () => toast.show({ variant: "success", title: name, message: typed }),
        (cause: unknown) => toast.show({ variant: "error", message: failureMessage(cause, t("Could not save.")) }),
      )
  }

  const provider = createMemo(() => (props.providerID ? providers().get(props.providerID) : undefined))

  const title = createMemo(() => {
    const value = provider()
    if (!value) return t("Select model")
    return value.name
  })

  // Buff (#562): модель выбирается с вариантом по умолчанию; окно вариантов само не открывается и
  // не перехватывает следующий ввод — вариант меняют командой /variants.
  function onSelect(providerID: string, modelID: string) {
    if (providerID === BuffClaudeCode.PROVIDER && claudeRefused())
      return toast.show({ variant: "warning", message: t(BuffClaudeCode.SWITCH_REFUSED) })
    local.model.set({ providerID, modelID }, { recent: true })
    dialog.clear()
    props.onSelected?.({ providerID, modelID })
  }

  return (
    <DialogSelect<ReturnType<typeof options>[number]["value"]>
      options={options()}
      actions={[
        {
          command: "model.dialog.provider",
          title: connected() ? t("Connect an integration") : t("View all integrations"),
          selection: "none",
          onTrigger() {
            dialog.replace(() => (
              <DialogIntegration
                onConnected={(providerID) => dialog.replace(() => <DialogModel providerID={providerID} />)}
              />
            ))
          },
        },
        {
          command: "model.dialog.manage",
          title: t("Manage models"),
          selection: "none",
          hidden: !connected(),
          onTrigger() {
            dialog.replace(() => <DialogModelManage />)
          },
        },
        {
          command: "model.dialog.refresh",
          title: t("Refresh models"),
          selection: "none",
          hidden: !connected(),
          onTrigger() {
            void refresh()
          },
        },
        {
          command: "model.dialog.add",
          title: t("Add model"),
          selection: "none",
          hidden: typable().length === 0,
          onTrigger() {
            void add()
          },
        },
        {
          command: "model.dialog.favorite",
          title: t("Favorite"),
          hidden: !connected(),
          onTrigger: (option) => {
            local.model.toggleFavorite(option.value as { providerID: string; modelID: string })
          },
        },
      ]}
      onFilter={setQuery}
      flat={true}
      skipFilter={true}
      title={title()}
      current={local.model.current()}
      focusCurrent={false}
      onMove={(option) => setHighlighted(option.value.providerID)}
      emptyView={
        empty().length ? (
          <box paddingLeft={4} paddingRight={4}>
            {typing().map((item) => (
              <text fg={theme.text.muted}>
                {t("{provider} gives no list: enter its models by hand.", { provider: item.name })}
              </text>
            ))}
            {waiting().length > 0 && (
              <text fg={theme.text.muted}>
                {t("No list of models yet from {providers}: it comes as soon as the provider answers.", {
                  providers: waiting()
                    .map((item) => item.name)
                    .join(", "),
                })}
              </text>
            )}
          </box>
        ) : undefined
      }
    />
  )
}

export function prioritizeFavorites<T extends { value: { providerID: string; modelID: string } }>(
  options: T[],
  favorites: Set<string>,
) {
  return options.toSorted(
    (a, b) => Number(favorites.has(modelPreferenceKey(b.value))) - Number(favorites.has(modelPreferenceKey(a.value))),
  )
}

export function sortModelOptions<
  T extends {
    providerID?: string
    providerName?: string
    releaseDate: string | number
    title: string
    footer?: string
  },
>(options: T[], grouped = true) {
  return options.toSorted((a, b) => {
    const provider = grouped
      ? Number(b.providerID === "opencode-go") - Number(a.providerID === "opencode-go") ||
        Number(b.providerID === "opencode") - Number(a.providerID === "opencode")
      : 0
    if (provider !== 0) return provider

    const name = grouped ? (a.providerName ?? "").localeCompare(b.providerName ?? "") : 0
    if (name !== 0) return name

    const free = Number(b.footer === t("Free")) - Number(a.footer === t("Free"))
    if (free !== 0) return free

    const release = Number(b.releaseDate) - Number(a.releaseDate)
    if (release !== 0) return release

    return a.title.localeCompare(b.title)
  })
}

function free(model: { cost: Array<{ input: number }> }) {
  return model.cost.length > 0 && model.cost.every((cost) => cost.input === 0)
}

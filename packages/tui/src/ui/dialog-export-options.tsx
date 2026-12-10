import { TextAttributes } from "@opentui/core"
import { BuffFeatures } from "@opencode/schema/buff-features"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { useDialog, type DialogContext } from "./dialog"
import { createStore } from "solid-js/store"
import { For, Show } from "solid-js"
import { t } from "../feature-plugins/buff/locale"

// Buff (#1122): Markdown or PDF, with or without the agent's work (thinking, tool calls, commands);
// JSON — the transfer format — only while session transfer is on. PDF is a file, never copied.
export type ExportFormat = "markdown" | "pdf" | "json"

export type ExportOptions = {
  action: "copy" | "export"
  format: ExportFormat
  work: boolean
  sanitize: boolean
}

export type DialogExportOptionsProps = {
  onConfirm?: (options: ExportOptions) => void
  onCancel?: () => void
}

type Active = ExportFormat | "work" | "sanitize" | "copy" | "export"

const FORMATS: readonly ExportFormat[] = BuffFeatures.sessionTransfer ? ["markdown", "pdf", "json"] : ["markdown", "pdf"]
const LABELS: Record<ExportFormat, string> = { markdown: "Markdown", pdf: "PDF", json: "JSON" }

export function DialogExportOptions(props: DialogExportOptionsProps) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const overlayTheme = useTheme()
  const [store, setStore] = createStore({
    format: "markdown" as ExportFormat,
    work: false,
    sanitize: false,
    active: "markdown" as Active,
  })
  const copyable = () => store.format !== "pdf"

  const confirm = (action: "copy" | "export") => {
    if (action === "copy" && !copyable()) return
    props.onConfirm?.({ action, format: store.format, work: store.work, sanitize: store.sanitize })
  }

  const activate = () => {
    if (store.active === "markdown" || store.active === "pdf" || store.active === "json") {
      setStore("format", store.active)
      return
    }
    if (store.active === "work") setStore("work", !store.work)
    if (store.active === "sanitize") setStore("sanitize", !store.sanitize)
    if (store.active === "copy" || store.active === "export") confirm(store.active)
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "tab",
        title: t("Next export option"),
        group: t("Dialog"),
        run: () => {
          const order: Active[] = [
            ...FORMATS,
            store.format === "json" ? "sanitize" : "work",
            ...(copyable() ? (["copy"] as const) : []),
            "export",
          ]
          setStore("active", order[(order.indexOf(store.active) + 1) % order.length])
        },
      },
      {
        bind: "return",
        title: t("Select export option"),
        group: t("Dialog"),
        run: activate,
      },
    ],
  }))

  const field = (active: boolean, on: boolean) => ({
    background: active
      ? theme.background.formfield.focused
      : on
        ? theme.background.formfield.selected
        : theme.background.formfield.base,
    text: active ? theme.text.formfield.focused : on ? theme.text.formfield.selected : theme.text.formfield.base,
  })

  const toggle = (key: "work" | "sanitize", label: string) => {
    const look = () => field(store.active === key, store[key])
    return (
      <box
        flexDirection="row"
        gap={1}
        backgroundColor={look().background}
        onMouseUp={() => {
          setStore("active", key)
          setStore(key, !store[key])
        }}
      >
        <text fg={look().text}>{store[key] ? "[x]" : "[ ]"}</text>
        <text fg={look().text}>{label}</text>
      </box>
    )
  }

  return (
    <box paddingLeft={2} paddingRight={2} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
          {t("Export chat")}
        </text>
        <text fg={theme.text.muted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <box flexDirection="row" gap={1}>
        <text fg={theme.text.base}>{t("Export as:")}</text>
        <box flexDirection="row" gap={1}>
          <For each={FORMATS}>
            {(format) => {
              const look = () => field(store.active === format, store.format === format)
              return (
                <box
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={look().background}
                  onMouseUp={() => setStore({ format, active: format })}
                >
                  <text fg={look().text}>
                    {store.format === format ? "◉" : "○"} {LABELS[format]}
                  </text>
                </box>
              )
            }}
          </For>
        </box>
      </box>
      <Show when={store.format !== "json"}>{toggle("work", t("With the agent's work"))}</Show>
      <Show when={store.format === "json"}>{toggle("sanitize", t("Sanitize sensitive data"))}</Show>
      <box flexDirection="row" justifyContent="flex-end" gap={1} paddingBottom={1}>
        <Show when={copyable()}>
          <box
            paddingLeft={4}
            paddingRight={4}
            backgroundColor={
              store.active === "copy" ? theme.background.formfield.focused : overlayTheme.background.raised.high
            }
            onMouseUp={() => confirm("copy")}
          >
            <text fg={store.active === "copy" ? theme.text.formfield.focused : overlayTheme.text.base}>
              {t("Copy")}
            </text>
          </box>
        </Show>
        <box
          paddingLeft={4}
          paddingRight={4}
          backgroundColor={
            store.active === "export"
              ? theme.background.action.primary.focused
              : theme.background.action.primary.base
          }
          onMouseUp={() => confirm("export")}
        >
          <text fg={store.active === "export" ? theme.text.action.primary.focused : theme.text.action.primary.base}>
            {t("Export")}
          </text>
        </box>
      </box>
    </box>
  )
}

DialogExportOptions.show = (dialog: DialogContext) => {
  return new Promise<ExportOptions | null>((resolve) => {
    dialog.replace(
      () => <DialogExportOptions onConfirm={(options) => resolve(options)} onCancel={() => resolve(null)} />,
      () => resolve(null),
    )
  })
}

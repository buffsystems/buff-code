import { TextAttributes } from "@opentui/core"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { useDialog } from "./dialog"
import { createStore } from "solid-js/store"
import { For } from "solid-js"
import { Locale } from "../util/locale"
import { t } from "../feature-plugins/buff/locale"

export type DialogConfirmProps = {
  title: string
  message: string
  onConfirm?: () => void
  onCancel?: () => void
  /** Buff (#1145): a third way out between cancel and confirm; shown only with its label. */
  onSecondary?: () => void
  label?: {
    confirm?: string
    cancel?: string
    secondary?: string
  }
}

type Choice = "confirm" | "cancel" | "secondary"

export function DialogConfirm(props: DialogConfirmProps) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const [store, setStore] = createStore({
    active: "confirm" as Choice,
  })
  const choices = (): Choice[] =>
    props.onSecondary && props.label?.secondary ? ["cancel", "secondary", "confirm"] : ["cancel", "confirm"]
  const choose = (key: Choice) => {
    if (key === "confirm") props.onConfirm?.()
    if (key === "cancel") props.onCancel?.()
    if (key === "secondary") props.onSecondary?.()
    dialog.clear()
  }
  const step = (direction: 1 | -1) => {
    const list = choices()
    setStore("active", list[(list.indexOf(store.active) + direction + list.length) % list.length]!)
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "return",
        title: t("Confirm dialog selection"),
        group: t("Dialog"),
        run: () => choose(store.active),
      },
      {
        bind: "left",
        title: t("Previous dialog option"),
        group: t("Dialog"),
        run: () => step(-1),
      },
      {
        bind: "right",
        title: t("Next dialog option"),
        group: t("Dialog"),
        run: () => step(1),
      },
    ],
  }))
  return (
    <box paddingLeft={2} paddingRight={2} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
          {props.title}
        </text>
        <text fg={theme.text.muted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <box paddingBottom={1}>
        <text fg={theme.text.muted}>{props.message}</text>
      </box>
      <box flexDirection="row" justifyContent="flex-end" paddingBottom={1}>
        <For each={choices()}>
          {(key) => (
            <box
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={key === store.active ? theme.background.action.primary.focused : undefined}
              onMouseUp={() => choose(key)}
            >
              <text fg={key === store.active ? theme.text.action.primary.focused : theme.text.muted}>
                {Locale.titlecase(props.label?.[key] ?? (key === "confirm" ? t("Confirm") : t("Cancel")))}
              </text>
            </box>
          )}
        </For>
      </box>
    </box>
  )
}

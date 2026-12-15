// Окно контекста (#837, эпик #783): диалог /context — максимум модели, пресеты в пределах окна
// модели, действующий лимит, свой размер числом. Слова — те же, что в окне (BuffContextWindow).
import { createMemo } from "solid-js"
import { BuffContextWindow } from "@opencode/schema/buff-context-window"
import { useLocal } from "../context/local"
import { DialogPrompt } from "../ui/dialog-prompt"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { useToast } from "../ui/toast"
import { t } from "../feature-plugins/buff/locale"

/** The dialog as a view: the choices for a model window and the cap in force; a pick reports tokens. */
export function DialogContextLimitView(props: {
  modelWindow: number | undefined
  /** The window is a fallback nobody named (#898). */
  assumed?: boolean
  current: number
  onSelect: (tokens: number) => void
  /** Name the model's window where its provider names none (#1143); absent — no such choice. */
  onNameWindow?: (tokens: number) => void
}) {
  const dialog = useDialog()
  const toast = useToast()
  /** Ask for a number of tokens, then hand it on. */
  const ask = (title: string, max: number | undefined, done: (tokens: number) => void) =>
    dialog.replace(() => (
      <DialogPrompt
        title={title}
        placeholder={props.current ? String(props.current) : "200000"}
        onConfirm={(value) => {
          const tokens = BuffContextWindow.parseCustom(value, max)
          if (tokens === undefined)
            return toast.show({
              title,
              message: t("From {min} to {max}", {
                min: BuffContextWindow.format(BuffContextWindow.MIN_CUSTOM),
                max: max ? BuffContextWindow.format(max) : "∞",
              }),
              variant: "error",
            })
          dialog.clear()
          done(tokens)
        }}
      />
    ))
  const naming = () => (props.assumed && props.onNameWindow ? props.onNameWindow : undefined)
  const options = createMemo(() => [
    ...BuffContextWindow.options(props.modelWindow, props.current, t, props.assumed === true).map((option) => ({
      value: option.id,
      title: option.label,
      description: option.hint,
      onSelect: () => {
        if (option.id !== BuffContextWindow.CUSTOM) {
          dialog.clear()
          const tokens = BuffContextWindow.parse(option.id)
          if (tokens !== undefined) props.onSelect(tokens)
          return
        }
        // An assumed window is no maximum for the person's own size.
        ask(t("Context limit in tokens"), props.assumed ? undefined : props.modelWindow, props.onSelect)
      },
    })),
    ...(naming()
      ? [
          {
            value: "window",
            title: `${t("Set the window")}…`,
            description: t("The model's own window, for every chat"),
            onSelect: () => ask(t("Set the window"), undefined, (tokens) => naming()?.(tokens)),
          },
        ]
      : []),
  ])
  return (
    <DialogSelect<string>
      options={options()}
      title={t("Select context window")}
      current={props.current ? String(props.current) : "0"}
      flat={true}
    />
  )
}

/** The dialog wired to the console's state: the session's cap, or the next session's draft. */
export function DialogContextLimit() {
  const local = useLocal()
  return (
    <DialogContextLimitView
      modelWindow={local.contextLimit.modelWindow()}
      assumed={local.contextLimit.modelWindowAssumed()}
      current={local.contextLimit.current()}
      onSelect={(tokens) => local.contextLimit.set(tokens)}
      onNameWindow={(tokens) => local.contextLimit.nameWindow(tokens)}
    />
  )
}

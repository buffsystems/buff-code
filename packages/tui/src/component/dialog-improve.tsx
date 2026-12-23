// «Help improve the model» in the console (#1237): the offer, one chat before it goes, the list of
// past chats. Views only — the data and the answers come from outside.
import { TextAttributes, type RGBA } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import type { BuffImprove } from "@opencode/schema/buff-improve"
import { createSignal, For, onMount, Show } from "solid-js"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { amountOf, dayOf, groupsOf, nodesOf, sendLabel, tickOf, toggled } from "../feature-plugins/buff/improve-view"
import { t } from "../feature-plugins/buff/locale"
import { useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"

type Answer<A> = { value: A; title: string }

/** A question with its answers in a row: arrows or tab move, enter answers. */
function Question<A>(props: {
  title: string
  lead: string
  /** The chat it is about. */
  chat?: string
  points?: readonly string[]
  answers: readonly Answer<A>[]
  onAnswer: (value: A) => void
}) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const raised = useTheme()
  const dimensions = useTerminalDimensions()
  const [active, setActive] = createSignal(props.answers.length - 1)
  onMount(() => {
    dialog.setSize("large")
    dialog.setCentered(true)
  })
  const move = (step: number) => setActive((was) => (was + step + props.answers.length) % props.answers.length)
  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      { bind: "right", title: t("Next answer"), group: t("Dialog"), run: () => void move(1) },
      { bind: "tab", title: t("Next answer"), group: t("Dialog"), run: () => void move(1) },
      { bind: "left", title: t("Previous answer"), group: t("Dialog"), run: () => void move(-1) },
      { bind: "shift+tab", title: t("Previous answer"), group: t("Dialog"), run: () => void move(-1) },
      {
        bind: "return",
        title: t("Give the answer"),
        group: t("Dialog"),
        run: () => props.onAnswer(props.answers[active()]!.value),
      },
    ],
  }))
  return (
    <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between" gap={1}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="word">
          {props.title}
        </text>
        <text fg={theme.text.muted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <text fg={theme.text.base} wrapMode="word">
        {props.lead}
      </text>
      <Show when={props.chat}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="word">
          {props.chat}
        </text>
      </Show>
      <Show when={props.points?.length}>
        <box flexDirection="column">
          <For each={props.points}>
            {(point) => (
              <box flexDirection="row" gap={1}>
                <text fg={theme.text.muted} flexShrink={0}>
                  •
                </text>
                <text fg={theme.text.base} wrapMode="word" flexShrink={1}>
                  {point}
                </text>
              </box>
            )}
          </For>
        </box>
      </Show>
      {/* A narrow terminal: the answers one under another, whole. */}
      <box flexDirection={dimensions().width < 72 ? "column" : "row"} justifyContent="flex-end" gap={1}>
        <For each={props.answers}>
          {(answer, index) => (
            <box
              paddingLeft={2}
              paddingRight={2}
              backgroundColor={
                index() === active() ? theme.background.action.primary.focused : raised.background.raised.high
              }
              onMouseUp={() => props.onAnswer(answer.value)}
            >
              <text fg={index() === active() ? theme.text.action.primary.focused : raised.text.base}>
                {answer.title}
              </text>
            </box>
          )}
        </For>
      </box>
    </box>
  )
}

const points = () => [
  t("We don’t use chats for training without your consent."),
  t("The chats you send are processed by a program; people don’t read them."),
  t("Chats are sent whole, with attachments. Personal data and keys are masked automatically before training."),
]

export type ImproveAnswer = "share" | "later" | "no"

/** The offer, once every so many new chats. Esc is «ask me later». */
export function DialogImproveOffer(props: { onAnswer: (answer: ImproveAnswer) => void }) {
  return (
    <Question<ImproveAnswer>
      title={t("Will you help improve our model?")}
      lead={t(
        "Share your past chats: they teach the model to reason better and to work with tools. You decide which chats to send.",
      )}
      points={points()}
      answers={[
        { value: "no", title: t("I won’t share") },
        { value: "later", title: t("Ask me later") },
        { value: "share", title: t("Share") },
      ]}
      onAnswer={props.onAnswer}
    />
  )
}

/** The answer to a refusal. */
export function DialogImproveThanks(props: { onClose: () => void }) {
  return (
    <Question<true>
      title={t("Thank you for using Buff")}
      lead={t(
        "We respect your choice and are glad to have you with us. If you change your mind, you can change this in the settings.",
      )}
      points={[t("In the console the settings are /improve")]}
      answers={[{ value: true, title: t("Continue") }]}
      onAnswer={props.onClose}
    />
  )
}

/** One chat: what happens to it, and the send. */
export function DialogImproveOne(props: { title: string; onAnswer: (send: boolean) => void }) {
  return (
    <Question<boolean>
      title={t("Send this chat?")}
      lead={t("It teaches the model to reason better and to work with tools.")}
      chat={props.title}
      points={points()}
      answers={[
        { value: false, title: t("Cancel") },
        { value: true, title: t("Send the chat") },
      ]}
      onAnswer={props.onAnswer}
    />
  )
}

const MARK = { all: "[x]", some: "[-]", none: "[ ]" }

/** Which past chats to send: every one ticked at first; the last rows send them or leave. */
export function DialogImprovePick(props: {
  chats: readonly BuffImprove.Chat[]
  onSend: (ids: string[]) => void
  onCancel: () => void
}) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const dimensions = useTerminalDimensions()
  onMount(() => {
    dialog.setSize("large")
    dialog.setCentered(true)
  })
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set(props.chats.map((chat) => chat.id)))
  const [open, setOpen] = createSignal<ReadonlySet<string>>(
    new Set(
      groupsOf(props.chats)
        .slice(0, 1)
        .map((group) => group.key),
    ),
  )
  const [focused, setFocused] = createSignal<string>()
  const nodes = () => nodesOf(props.chats, open())
  const flip = (key: string) =>
    setOpen((was) => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const tick = (key: string | undefined) => {
    const node = nodes().find((one) => one.key === key)
    if (node) setPicked((was) => toggled(node.chats, was))
  }
  const options = (): DialogSelectOption<string>[] => [
    ...nodes().map((node): DialogSelectOption<string> => ({
      value: node.key,
      title: `${node.kind === "chat" ? "  " : ""}${node.title}`,
      titleWidth: 56,
      footer:
        node.kind === "chat"
          ? `${node.chats[0].changed ? `${t("Changed since sent")} · ` : ""}${dayOf(node.chats[0].updated)}`
          : amountOf(node.chats, picked()),
      footerColor: theme.text.muted,
      gutter: (color: RGBA) => <text fg={color}>{MARK[tickOf(node.chats, picked())]}</text>,
    })),
    {
      value: "send",
      title: sendLabel(picked().size),
      category: "answer",
      categoryView: <box />,
      fg: picked().size ? undefined : theme.text.muted,
    },
    { value: "cancel", title: t("Cancel"), category: "answer", categoryView: <box /> },
  ]
  return (
    <DialogSelect<string>
      title={t("Which chats to send")}
      titleView={
        <box flexDirection="column" flexGrow={1} flexBasis={0} paddingRight={1}>
          <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="word">
            {t("Which chats to send")}
          </text>
          <text fg={theme.text.muted} wrapMode="word">
            {t("Untick the chats you don’t want to share.")}
          </text>
        </box>
      }
      maxHeight={dimensions().height - 2}
      options={options()}
      renderFilter={false}
      preserveSelection
      onCancel={props.onCancel}
      onMove={(option) => setFocused(option.value)}
      onSelect={(option) => {
        if (option.value === "send") return picked().size ? props.onSend([...picked()]) : undefined
        if (option.value === "cancel") return props.onCancel()
        if (option.value.startsWith("project:")) return flip(option.value)
        tick(option.value)
      }}
      bindings={[
        {
          bind: "space",
          title: t("Tick or clear the row"),
          group: t("Dialog"),
          run: () => tick(focused() ?? nodes()[0]?.key),
        },
      ]}
      footerHints={[
        { title: "space", label: t("tick") },
        { title: "enter", label: t("show / hide") },
      ]}
    />
  )
}

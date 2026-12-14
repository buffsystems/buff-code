// Stories (#1138): bringing a Claude Code and Codex setup over to Buff Code in the console — the
// machine's offer (enter unfolds a group), a project's offer, the background line and the result.
import type { Plugin } from "@opencode/plugin/tui"
import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, onMount, type JSX } from "solid-js"
import {
  DialogHarnessOfferView,
  DialogHarnessResultView,
  HarnessProgressLine,
  type HarnessOffer,
} from "../../../component/dialog-harness-import"
import { StoryFooter } from "./footer"
import { machineOffer, machineResult, partialPick, projectOffer } from "./harness-import.fixtures"
import type { Story } from "./index"

function Screen(props: { context: Plugin.Context; title: string; status?: string; children?: JSX.Element }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "Back to storybook",
        group: "Storybook",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
    ],
  }))
  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={theme.background.base}>
      <box paddingLeft={2} paddingRight={2} paddingTop={1} flexGrow={1}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
          shop-api
        </text>
        <text fg={theme.text.muted}>~/work/shop-api</text>
        <box flexGrow={1} />
        {props.children}
      </box>
      <StoryFooter
        context={props.context}
        title={props.title}
        status={props.status}
        controls={[{ shortcut: "esc", label: "back" }]}
      />
    </box>
  )
}

function OfferStory(props: {
  context: Plugin.Context
  offer: () => HarnessOffer
  expanded: string[]
  picked?: (offer: HarnessOffer) => string[]
}) {
  const [answer, setAnswer] = createSignal("")
  onMount(() =>
    props.context.ui.dialog.show(() => {
      const offer = props.offer()
      return (
        <DialogHarnessOfferView
          offer={offer}
          expanded={props.expanded}
          picked={props.picked?.(offer)}
          onMove={(kinds) => {
            setAnswer(`move: ${kinds.length}`)
            props.context.ui.dialog.clear()
          }}
          onDecline={() => {
            setAnswer("declined")
            props.context.ui.dialog.clear()
          }}
        />
      )
    }),
  )
  return <Screen context={props.context} title="storybook / harness import offer" status={answer()} />
}

export const harnessOfferStory: Story = {
  id: "harness-offer",
  title: "Claude Code and Codex: machine offer",
  render: (context) => <OfferStory context={context} offer={machineOffer} expanded={[]} />,
}

export const harnessOfferPartialStory: Story = {
  id: "harness-offer-partial",
  title: "Claude Code and Codex: machine offer, partly picked",
  render: (context) => (
    <OfferStory
      context={context}
      offer={machineOffer}
      expanded={["chats", "chats/claude:notifications"]}
      picked={partialPick}
    />
  ),
}

export const harnessProjectOfferStory: Story = {
  id: "harness-project-offer",
  title: "Claude Code and Codex: project offer",
  render: (context) => <OfferStory context={context} offer={projectOffer} expanded={["memory", "personalMcp"]} />,
}

export const harnessProgressStory: Story = {
  id: "harness-progress",
  title: "Claude Code and Codex: chats in the background",
  render: (context) => (
    <Screen context={context} title="storybook / harness import progress">
      <HarnessProgressLine done={120} total={412} />
      <box height={1} />
    </Screen>
  ),
}

function ResultStory(props: { context: Plugin.Context }) {
  onMount(() =>
    props.context.ui.dialog.show(() => <DialogHarnessResultView scope="machine" groups={machineResult()} />),
  )
  return <Screen context={props.context} title="storybook / harness import result" />
}

export const harnessResultStory: Story = {
  id: "harness-result",
  title: "Claude Code and Codex: result",
  render: (context) => <ResultStory context={context} />,
}

// Story (#1238): the quiet offer to sign in over the prompt. Clicking the words or ✕ only says what
// would happen; narrow terminals wrap the words, ✕ stays in its corner.
import type { Plugin } from "@opencode/plugin/tui"
import { createSignal, Show } from "solid-js"
import { SignInLine } from "../../buff/account"
import { StoryFooter } from "./footer"
import type { Story } from "./index"

function SignInLineStory(props: { context: Plugin.Context }) {
  const theme = props.context.theme
  const [closed, setClosed] = createSignal(false)
  const [message, setMessage] = createSignal<string>()
  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "Back to storybook",
        group: "Storybook",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
      {
        bind: "r",
        title: "Reset",
        group: "Storybook",
        run: () => {
          setClosed(false)
          setMessage(undefined)
        },
      },
    ],
  }))
  return (
    <box flexDirection="column" flexGrow={1}>
      <box flexGrow={1} />
      <Show when={!closed()}>
        <SignInLine
          context={props.context}
          onSignIn={() => setMessage("sign in to the Buff account")}
          onClose={() => setClosed(true)}
        />
      </Show>
      <box height={4} margin={1} backgroundColor={theme.background.raised.base} />
      <StoryFooter
        context={props.context}
        title="Offer to sign in"
        status={closed() ? "closed" : "shown"}
        message={message()}
        controls={[
          { shortcut: "r", label: "reset" },
          { shortcut: "esc", label: "back" },
        ]}
      />
    </box>
  )
}

export const signInLineStory: Story = {
  id: "sign-in-line",
  title: "Offer to sign in",
  render: (context) => <SignInLineStory context={context} />,
}

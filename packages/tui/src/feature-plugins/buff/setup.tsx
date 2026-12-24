import { onCleanup } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { BuffSetup } from "@opencode/schema/buff-setup"
import { askedHere, forgetAskedHere } from "../../util/asked-here"
import { t } from "./locale"

/**
 * Режим «Настройка» в консоли (#765): `/setup [просьба]` — новая сессия режима (команда ядра);
 * переключить текущую сессию в режим — сменой агента (shift+tab), как и «План». Когда сессия
 * настройки открыта из этой переписки — командой или моделью по согласию человека, — в её вкладку
 * переходит та консоль, где человек это попросил (#1261). Список сессий показывает сессии режима своей группой.
 */

function Follow(props: { context: Context; sessionID: string }) {
  const { context } = props
  const rpc = context.client.rpc(BuffSetup.Rpc)
  const stop = new AbortController()
  onCleanup(() => stop.abort())
  void (async () => {
    for await (const event of rpc.events.subscribe("opened", { signal: stop.signal })) {
      if (event.data.from !== props.sessionID || !askedHere(props.sessionID)) continue
      if (!context.ui.tabs.focus(event.data.session))
        context.ui.router.navigate({ type: "session", sessionID: event.data.session })
      context.ui.toast.show({ message: t("Self-setup continues in a new chat; this one is in the next tab."), variant: "info" })
    }
  })().catch(() => undefined)
  return null
}

export default Plugin.define({
  id: "buff.setup",
  setup(context) {
    for (const type of [
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
    ] as const)
      context.data.on(type, (event) => forgetAskedHere(event.data.sessionID))
    context.ui.slot({
      append: "session.composer.top",
      render: (input) => <Follow context={context} sessionID={input.sessionID} />,
    })
  },
})

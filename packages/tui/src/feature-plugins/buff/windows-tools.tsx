import { onCleanup } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { BuffWindowsTools } from "@opencode/schema/buff-windows-tools"
import { followDirectory } from "./follow"
import { t } from "./locale"

/**
 * Инструменты для команд в Windows (#1135) в консоли: служба сама качает bash, Python, jq и zip в
 * свою папку; консоль говорит, что загрузка началась и что она не удалась (модель тем временем в
 * PowerShell, повтор — сам). Ход в процентах, «Удалить» и «Скачать заново» — в настройках окна.
 */
function Follow(props: { context: Context }) {
  const { context } = props
  const rpc = context.client.rpc(BuffWindowsTools.Rpc)
  const stop = new AbortController()
  onCleanup(() => stop.abort())
  let last: BuffWindowsTools.Status | undefined
  const see = (next: BuffWindowsTools.Status) => {
    const toast = BuffWindowsTools.announce(last, next, t)
    last = next
    if (toast) context.ui.toast.show({ ...toast, duration: toast.variant === "warning" ? 15_000 : 5_000 })
  }
  // Каталог TUI узнаёт после подключения; до него запрос ушёл бы без расположения.
  let started = false
  followDirectory(
    () => context.location?.directory,
    () => {
      if (started) return
      started = true
      void rpc
        .status(undefined, { location: context.location })
        .then(see)
        .catch(() => undefined)
      void (async () => {
        for await (const event of rpc.events.subscribe("changed", { signal: stop.signal })) see(event.data)
      })().catch(() => undefined)
    },
  )
  return null
}

export default Plugin.define({
  id: "buff.windows-tools",
  setup(context) {
    context.ui.slot({ append: "app", render: () => <Follow context={context} /> })
  },
})

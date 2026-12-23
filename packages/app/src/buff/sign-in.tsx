import type { useDialog } from "@opencode/ui/context/dialog"
import { BUFF_ACCOUNT } from "./providers"

/** Вход аккаунтом Buff (#966) — окно подключения, сразу на нём: его страница открывается в браузере. */
export function openBuffSignIn(dialog: ReturnType<typeof useDialog>, directory: string): void {
  void import("@/providers/connect/dialog").then(({ DialogConnectProvider, useProviderConnectController }) => {
    dialog.show(() => {
      const controller = useProviderConnectController()
      controller.select(BUFF_ACCOUNT)
      return <DialogConnectProvider directory={directory} controller={controller} />
    })
  })
}

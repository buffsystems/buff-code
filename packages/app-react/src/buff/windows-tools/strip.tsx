// A quiet strip above the prompt (#1135) while Buff Code downloads its command-line tools for
// Windows, and a warning when that failed — the model's commands meanwhile run in PowerShell.
// The words are shared with the console (BuffWindowsTools); nothing shows elsewhere.

import { Button } from "@buff/ui/react"
import { BuffWindowsTools } from "@opencode/schema/buff-windows-tools"
import { Download, TriangleAlert } from "lucide-react"
import { createStore } from "../../core/store"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { useStore } from "../../react/use-store"
import { useWindowsToolsStatus } from "./use-status"
import "../bar.css"

// «Hide» lasts until the window restarts; the download goes on by itself.
const hidden = createStore(false)

export function BuffWindowsToolsStrip(props: { server: Server }) {
  const t = useI18n().buff.t
  const dismissed = useStore(hidden, (value) => value)
  const tools = useWindowsToolsStatus(props.server)
  const notice = tools.status && !dismissed ? BuffWindowsTools.notice(tools.status, t) : undefined
  if (!notice) return null
  const Icon = notice.tone === "warning" ? TriangleAlert : Download
  return (
    <div className="buff-bar" data-component="buff-windows-tools" data-tone={notice.tone}>
      <Icon aria-hidden className="buff-bar__icon" />
      <span className="buff-bar__text">{notice.text}</span>
      {tools.status?.state === "failed" && (
        <Button size="sm" variant="ghost" data-action="buff-windows-tools-retry" onClick={() => void tools.install()}>
          {t("Try now")}
        </Button>
      )}
      <Button size="sm" variant="ghost" data-action="buff-windows-tools-hide" onClick={() => hidden.set(() => true)}>
        {t("Hide")}
      </Button>
    </div>
  )
}

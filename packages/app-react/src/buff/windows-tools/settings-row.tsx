// The settings row of the Windows command-line tools (#1135), next to the shell choice: whether
// Buff Code's own bash, git, Python, jq and zip are installed; «Remove» them, «Download again»
// after a removal, «Try now» after a failure.
// Shown only where they apply (Windows builds).

import { Button } from "@buff/ui/react"
import { BuffWindowsTools } from "@opencode/schema/buff-windows-tools"
import { useState } from "react"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { SettingsRow } from "../../settings/kit"
import { useWindowsToolsStatus } from "./use-status"

export function BuffWindowsToolsRow(props: { server: Server }) {
  const t = useI18n().buff.t
  const tools = useWindowsToolsStatus(props.server)
  const [busy, setBusy] = useState(false)
  const status = tools.status
  if (!status || status.state === "off") return null
  const act = (action: () => Promise<unknown>) => {
    setBusy(true)
    void action()
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  const ours = status.parts.some((part) => part.source === "ours")
  return (
    <SettingsRow
      title={t("Tools for commands")}
      description={
        <>
          {t(
            "bash, git, Python, jq and zip for the model's commands on Windows, downloaded once into Buff Code's folder. Your own Git Bash and Python come first.",
          )}{" "}
          <span data-slot="buff-windows-tools-state">{BuffWindowsTools.summary(status, t)}</span>
        </>
      }
    >
      {(status.state === "failed" || status.state === "removed") && (
        <Button
          size="sm"
          variant="outline"
          data-action="buff-windows-tools-install"
          disabled={busy}
          onClick={() => act(tools.install)}
        >
          {status.state === "failed" ? t("Try now") : t("Download again")}
        </Button>
      )}
      {status.state === "ready" && ours && (
        <Button
          size="sm"
          variant="ghost"
          data-action="buff-windows-tools-remove"
          disabled={busy}
          onClick={() => act(tools.remove)}
        >
          {t("Remove")}
        </Button>
      )}
    </SettingsRow>
  )
}

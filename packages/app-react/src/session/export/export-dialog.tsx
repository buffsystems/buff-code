// «Export…» (#1122): the chat as a file — Markdown or PDF, the conversation only or with the
// agent's work (thinking, tool calls, commands). The file is made by this machine's service
// (`buff.export`) from the whole chat, so a long chat needs no paging here.

import { Button, Callout, Dialog, DialogBody, DialogFooter, Segmented, Switch } from "@buff/ui/react"
import { BuffExport } from "@opencode/schema/buff-export"
import { useState } from "react"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { showToast } from "../../shell/notifications/toast"

type Format = "md" | "pdf"

const words = (error: unknown, fallback: string) =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message
    : fallback

/** The file to the person's computer: the browser's download, which the window asks where to save. */
export function saveExport(file: { name: string; mime: string; data: string }) {
  const bytes = Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mime }))
  const link = document.createElement("a")
  link.href = url
  link.download = file.name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function ExportDialog(props: { server: Server; sessionID: string; onClose: () => void }) {
  const i18n = useI18n()
  const t = i18n.buff.t
  const [rpc] = useState(() => props.server.api().rpc(BuffExport.Rpc))
  const [format, setFormat] = useState<Format>("md")
  const [work, setWork] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      const file = await rpc.file({ session: props.sessionID, format, work })
      saveExport(file)
      showToast({ title: t("Chat exported"), description: file.name })
      props.onClose()
    } catch (err) {
      setError(t(words(err, "Could not export the chat.")))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open size="sm" title={t("Export chat")} busy={busy} onOpenChange={(open) => !open && props.onClose()}>
      <DialogBody>
        <div className="flex flex-col gap-4" data-component="export-dialog">
          <Segmented<Format>
            label={t("Format")}
            value={format}
            onChange={setFormat}
            options={[
              { id: "md", label: "Markdown" },
              { id: "pdf", label: "PDF" },
            ]}
          />
          <label className="flex items-center justify-between gap-3 text-[13px]">
            <span className="flex flex-col">
              <span>{t("With the agent's work")}</span>
              <span className="text-muted-foreground">{t("Thinking, tool calls and commands")}</span>
            </span>
            <Switch checked={work} onCheckedChange={setWork} aria-label={t("With the agent's work")} />
          </label>
          {error && (
            <Callout tone="crit" role="alert">
              {error}
            </Callout>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={props.onClose} disabled={busy}>
          {t("Cancel")}
        </Button>
        <Button variant="primary" onClick={() => void run()} disabled={busy} data-action="export-chat">
          {t("Export")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

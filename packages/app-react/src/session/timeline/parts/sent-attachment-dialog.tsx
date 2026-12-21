// Buff (#1201): an attachment of a sent message opened from its card or its mark — read-only: a
// picture large, a text whole with Copy, a PDF, video or audio by itself, any other file by its type
// and size. A file sent by path is read from this window's memory of it or from the chat's folder.

import { Button, Dialog, DialogBody } from "@buff/ui/react"
import { getFilename } from "@opencode/util/path"
import { useEffect, useState } from "react"
import { useI18n } from "../../../i18n/provider"
import { FileFacts, Media } from "../../attachment-preview"
import { pickedFileAt } from "../../composer/attachments/attachments"
import { useTimeline } from "../context"
import { useSessionDirectory } from "../tools/session"
import { dataBytes, projectPath, sentView } from "./sent-attachment"
import { useCopied, writeClipboard } from "./text"

export type SentFile = {
  name: string
  mime: string
  /** What the dialog is called when not the file's name: «Текст · 10 строк». */
  title?: string
  /** An inline file's data URL. */
  url?: string
  /** A file sent by path. */
  path?: string
}

export function SentAttachmentDialog(props: { file: SentFile; onClose(): void }) {
  const i18n = useI18n()
  const t = i18n.buff.t
  const [copied, markCopied] = useCopied()
  const bytes = useSentBytes(props.file)
  const view = bytes ? sentView(props.file.mime, bytes) : undefined
  const src = useObjectUrl(view?.kind === "media" ? bytes : undefined, props.file.mime)
  const title = props.file.title ?? getFilename(props.file.name)
  return (
    <Dialog
      open
      size={view?.kind === "media" ? "xl" : "lg"}
      title={title}
      closeLabel={i18n.t("ui.common.close")}
      onOpenChange={(open) => !open && props.onClose()}
    >
      <DialogBody>
        <div className="buff-preview" data-component="buff-sent-attachment" data-kind={view?.kind}>
          <FileFacts name={props.file.name} mime={props.file.mime} bytes={bytes?.length} path={props.file.path} />
          {bytes === undefined && <span className="buff-billing__note">{t("Loading…")}</span>}
          {bytes === null && <span className="buff-billing__note">{t("The preview is available until the window restarts.")}</span>}
          {view?.kind === "facts" && <span className="buff-billing__note">{t("This file type is not shown here.")}</span>}
          {view?.kind === "media" && src && <Media src={src} kind={view.media} title={title} />}
          {view?.kind === "text" && (
            <>
              <pre className="ui-code-block buff-preview__text">{view.text}</pre>
              <div className="buff-preview__actions">
                <Button
                  variant="outline"
                  data-action="buff-sent-copy"
                  onClick={() => void writeClipboard(view.text).then((done) => done && markCopied())}
                >
                  {copied ? t("Copied") : t("Copy")}
                </Button>
              </div>
            </>
          )}
        </div>
      </DialogBody>
    </Dialog>
  )
}

/** The file's bytes; `null` when this window cannot reach them, `undefined` while they load. */
function useSentBytes(file: SentFile) {
  const timeline = useTimeline()
  const directory = useSessionDirectory()
  const [bytes, setBytes] = useState<Uint8Array | null | undefined>(() => (file.url ? (dataBytes(file.url) ?? null) : undefined))
  useEffect(() => {
    if (file.url) return
    const picked = file.path ? pickedFileAt(file.path) : undefined
    const inFolder = file.path ? projectPath(directory, file.path) : undefined
    const load = picked
      ? picked.arrayBuffer().then((buffer) => new Uint8Array(buffer))
      : inFolder
        ? timeline.server.api().file.read({ path: inFolder, location: { directory } })
        : Promise.resolve(null)
    let live = true
    void load.then(
      (value) => live && setBytes(value),
      () => live && setBytes(null),
    )
    return () => {
      live = false
    }
  }, [file.url, file.path, directory, timeline.server])
  return bytes
}

function useObjectUrl(bytes: Uint8Array | null | undefined, mime: string) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!bytes) return setUrl(undefined)
    const next = URL.createObjectURL(new Blob([bytes.slice()], { type: mime }))
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [bytes, mime])
  return url
}

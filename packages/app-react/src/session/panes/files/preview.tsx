// Buff (#451, #808): the preview of a Markdown / Mermaid / HTML file (rendered, with a Preview / Source switch)
// and of a PDF or a video (embedded) — the Solid window's buff/file-preview.tsx.

import { mimeOf, previewKind } from "@opencode/app/react-reuse/file-content"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { useI18n } from "../../../i18n/provider"
import { Markdown } from "../../timeline/markdown/markdown"
import { besidePath, createFolderProbe, MarkdownFilesContext } from "../../timeline/markdown/files"
import { ReadImageContext } from "../../timeline/markdown/image-preview"
import { sideActions } from "../side-actions"
import type { Files } from "./model"

/** A Mermaid file is shown as the diagram its fenced block draws. */
const mermaid = (source: string) => "```mermaid\n" + source.trimEnd() + "\n```\n"

/**
 * Buff (#451): Markdown and Mermaid get a Preview / Source switch, PDF and video an embedded
 * player read when shown; everything else is the file itself.
 */
export function FilePreview(props: { files: Files; path: string; source: string; children: ReactNode }) {
  const i18n = useI18n()
  const kind = previewKind(props.path)
  const [source, setSource] = useState(false)
  const { files, path } = props
  const doc = useMemo(() => {
    const beside = (named: string) => besidePath(path, named)
    const exists = createFolderProbe(files.fileNames)
    return {
      readImage: (named: string, signal: AbortSignal) => files.readPicture(beside(named), signal),
      files: {
        exists: async (named: string[]) => {
          const there = await exists(named.map(beside))
          return new Set(named.filter((n) => there.has(beside(n))))
        },
        open: (named: string) => void sideActions()?.openFile(beside(named)),
      },
    }
  }, [files, path])
  if (kind === "pdf" || kind === "video") return <Embedded files={props.files} path={props.path} kind={kind} />
  if (kind !== "markdown" && kind !== "mermaid" && kind !== "html") return props.children
  return (
    // #1045, #1046: a frame of its own — `.buff-preview` is the attachment dialog's 70vh scroller.
    <div className="buff-file-preview" data-component="buff-preview">
      <div className="buff-preview-switch" role="tablist">
        <button type="button" role="tab" aria-selected={!source} data-active={!source} data-action="buff-preview-view" onClick={() => setSource(false)}>
          {i18n.buff.t("Preview")}
        </button>
        <button type="button" role="tab" aria-selected={source} data-active={source} data-action="buff-preview-source" onClick={() => setSource(true)}>
          {i18n.buff.t("Source")}
        </button>
      </div>
      {source ? (
        props.children
      ) : (
        kind === "html" ? (
          <Page path={props.path} source={props.source} />
        ) : (
          <div className="buff-preview-markdown" data-component="buff-preview-markdown">
            {/* #1047, #1048: the document's pictures and links are read from its own folder. */}
            <ReadImageContext value={doc.readImage}>
              <MarkdownFilesContext value={doc.files}>
                <Markdown text={kind === "mermaid" ? mermaid(props.source) : props.source} cacheKey={`buff-preview:${props.path}`} />
              </MarkdownFilesContext>
            </ReadImageContext>
          </div>
        )
      )}
    </div>
  )
}

/**
 * Buff (#808): a page drawn as the browser would — in a sandboxed frame: its scripts run, but it
 * reaches neither the window nor its storage; a link opens in a new window.
 */
function Page(props: { path: string; source: string }) {
  return (
    <iframe
      srcDoc={props.source}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      className="buff-preview-page"
      data-component="buff-preview-page"
      title={props.path}
    />
  )
}

function Embedded(props: { files: Files; path: string; kind: "pdf" | "video" }) {
  const i18n = useI18n()
  const [url, setUrl] = useState<{ src?: string; error?: boolean }>({})
  useEffect(() => {
    const active = { value: true, src: undefined as string | undefined }
    void props.files.readBytes(props.path).then(
      (bytes) => {
        if (!active.value) return
        active.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeOf(props.path) ?? "application/octet-stream" }))
        setUrl({ src: active.src })
      },
      () => active.value && setUrl({ error: true }),
    )
    return () => {
      active.value = false
      if (active.src) URL.revokeObjectURL(active.src)
    }
  }, [props.files, props.path])
  if (!url.src)
    return (
      <div className="ui-note px-6 py-4">
        {url.error ? i18n.buff.t("Could not open the file.") : i18n.buff.t("Loading…")}
      </div>
    )
  if (props.kind === "video") return <video src={url.src} controls className="buff-media-view" title={props.path} />
  return <iframe src={url.src} className="buff-media-view h-full w-full" title={props.path} />
}

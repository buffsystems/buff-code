// An attachment's contents and facts as its preview shows them (#459, #1201) — in the composer
// before sending and in the sent message after: a picture, PDF, video or audio by itself, a text
// whole; above them the file's type and size.

import { BuffSendFile } from "@opencode/schema/buff-send-file"
import { typeLabel } from "@opencode/session-ui/message-file"
import type { MediaKind } from "@opencode/app/react-reuse/file-content"
import { useEffect, useState } from "react"
import { useI18n } from "../i18n/provider"
import "./composer/buff/buff.css"

export function Media(props: { src: string; kind: MediaKind; title: string }) {
  const i18n = useI18n()
  const [text, setText] = useState<string>()
  useEffect(() => {
    if (props.kind !== "text") return
    void fetch(props.src)
      .then((response) => response.text())
      .then(setText, () => setText(""))
  }, [props.src, props.kind])
  if (props.kind === "image") return <img className="buff-preview__image" data-component="buff-preview-image" src={props.src} alt={props.title} />
  if (props.kind === "pdf") return <iframe className="buff-preview__pdf" data-component="buff-preview-pdf" src={props.src} title={props.title} />
  if (props.kind === "video") return <video data-component="buff-preview-video" src={props.src} controls />
  if (props.kind === "audio") return <audio data-component="buff-preview-audio" src={props.src} controls />
  if (text === undefined) return <span className="buff-billing__note">{i18n.buff.t("Loading…")}</span>
  return (
    <pre className="ui-code-block buff-preview__text" data-component="buff-preview-text">
      {text}
    </pre>
  )
}

/** «TXT · 2 KB», and where the file lies when it went by path. */
export function FileFacts(props: { name: string; mime: string; bytes?: number; path?: string }) {
  const i18n = useI18n()
  const facts = [
    typeLabel(props.name, props.mime, i18n.t("ui.common.file")),
    props.bytes === undefined ? undefined : BuffSendFile.sizeOf(props.bytes, i18n.buff.t),
  ].filter(Boolean)
  return (
    <span className="buff-preview__facts" data-component="buff-preview-facts" title={props.path}>
      {facts.join(" · ")}
      {props.path && <span className="buff-preview__path">{props.path}</span>}
    </span>
  )
}

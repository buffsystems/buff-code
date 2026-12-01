import { PictureTiles } from "@buff/ui/react"
import { useEffect, useRef, useState } from "react"
import type { ReadMarkdownImage } from "../markdown/images"

/** How long a picture may take to be read (ms) before its tile gives the place to the file's card (#1038). */
export const PICTURE_WAIT_MS = 20_000

/**
 * Buff (#1033): a picture the agent handed over, as a small preview of itself — a tile that opens
 * the picture large, as on the phone and the web. The file is read through the service when the
 * tile appears and again whenever `stamp` changes (the chat stopped or started working): the agent
 * may have redrawn it, and a picture is never left as it was. Nothing is kept between tiles.
 * A file that gives no picture is told to the caller, which shows a file's card instead.
 */
export function SentPicture(props: {
  path: string
  name: string
  note?: string | undefined
  read: ReadMarkdownImage | undefined
  stamp: unknown
  labels: { list: string; open: string }
  onOpen: (src: string, name: string) => void
  onUnread: () => void
  onContentRendered?: (() => void) | undefined
  /** How long the file may take before the card takes the tile's place; a test's own. */
  waitMs?: number | undefined
}) {
  const [src, setSrc] = useState<string>()
  const shown = useRef<string | undefined>(undefined)
  const rendered = useRef(props.onContentRendered)
  rendered.current = props.onContentRendered
  const unread = useRef(props.onUnread)
  unread.current = props.onUnread
  const { read, path, stamp } = props
  useEffect(() => {
    if (!read) return
    const controller = new AbortController()
    // Nothing to show and nothing shown: a card. A picture already shown stays.
    const none = () => (shown.current ? undefined : unread.current())
    // The wait is bounded (#1038): a file that does not come gives the tile's place to the card.
    const late = setTimeout(() => {
      controller.abort()
      none()
    }, props.waitMs ?? PICTURE_WAIT_MS)
    void read(path, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        clearTimeout(late)
        if (!blob) return none()
        const old = shown.current
        shown.current = URL.createObjectURL(blob)
        setSrc(shown.current)
        if (old) URL.revokeObjectURL(old)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        clearTimeout(late)
        none()
      })
    return () => {
      clearTimeout(late)
      controller.abort()
    }
  }, [path, read, stamp])
  useEffect(
    () => () => {
      if (shown.current) URL.revokeObjectURL(shown.current)
    },
    [],
  )
  return (
    <PictureTiles
      label={props.labels.list}
      openLabel={props.labels.open}
      onRatio={() => rendered.current?.()}
      // Bytes the window does not draw: a card, like a file that gave no picture.
      onBroken={() => unread.current()}
      items={[
        {
          id: path,
          name: props.name,
          ...(props.note ? { alt: props.note } : {}),
          ...(src ? { src, onOpen: () => props.onOpen(src, props.name) } : {}),
        },
      ]}
    />
  )
}

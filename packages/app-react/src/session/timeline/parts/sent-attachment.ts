// Buff (#1201): what a sent message's attachment shows when it is opened — its bytes from the data
// URL it went with, or, for a file sent by path, from the chat's folder.

import { mediaKind, type MediaKind } from "@opencode/app/react-reuse/file-content"

export type SentView = { kind: "text"; text: string } | { kind: "media"; media: Exclude<MediaKind, "text"> } | { kind: "facts" }

/** The bytes of an inline file sent as a data URL; none for any other source. */
export function dataBytes(url: string): Uint8Array | undefined {
  const match = /^data:[^,]*;base64,(.*)$/s.exec(url)
  if (!match) return undefined
  return Uint8Array.from(atob(match[1] ?? ""), (char) => char.charCodeAt(0))
}

/** A text whole, a picture, PDF, video or audio by itself; any other file by its name and size. */
export function sentView(mime: string, bytes: Uint8Array): SentView {
  const media = mediaKind(mime)
  if (media && media !== "text") return { kind: "media", media }
  const text = asText(bytes)
  if (text !== undefined && (media === "text" || binaryMime(mime))) return { kind: "text", text }
  return { kind: "facts" }
}

/** The file's path inside the chat's folder, which the window may read; none outside it. */
export function projectPath(directory: string, path: string): string | undefined {
  const root = directory.replace(/\\/g, "/").replace(/\/+$/, "")
  const file = path.replace(/\\/g, "/")
  if (!root || !file.startsWith(`${root}/`)) return undefined
  return file.slice(root.length + 1) || undefined
}

// A type that says nothing about the bytes: they may still be a text.
const binaryMime = (mime: string) => mime === "" || mime === "application/octet-stream"

function asText(bytes: Uint8Array): string | undefined {
  if (bytes.subarray(0, 8000).includes(0)) return undefined
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

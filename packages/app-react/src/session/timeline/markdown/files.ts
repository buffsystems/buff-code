// Buff (#1047, #1048): the files a Markdown text names in the window. A link to a file is one only
// to a file that is there — read from the chat's folder, or from the previewed document's own; a
// link to no file is its words, never a press that fails. Each folder is listed once a while.
import type { OpenCodeClient } from "@opencode/client/promise"
import { getFilename } from "@opencode/util/path"
import { createContext, use } from "react"

export type MarkdownFiles = {
  /** Which of these paths, as the text writes them, are files that are there. */
  exists: (paths: string[]) => Promise<ReadonlySet<string>>
  /** Opens a file of the chat's folder in a tab. */
  open: (path: string) => void
}

export const MarkdownFilesContext = createContext<MarkdownFiles | undefined>(undefined)
export const useMarkdownFiles = () => use(MarkdownFilesContext)

const SCHEME = /^[a-z][a-z\d+.-]*:/i

/** A path inside the chat's folder, tidied; null — it leaves the folder (`..`, absolute, `~`). */
function inside(path: string): string | null {
  if (!path || path.startsWith("/") || path.startsWith("~") || SCHEME.test(path)) return null
  const parts: string[] = []
  for (const part of path.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") return null
    parts.push(part)
  }
  return parts.length ? parts.join("/") : null
}

/** A name as the document at `file` writes it, from that document's folder. */
export function besidePath(file: string, path: string): string {
  if (path.startsWith("/") || path.startsWith("~") || SCHEME.test(path)) return path
  const parts = file.split("/").slice(0, -1)
  for (const part of path.split("/")) {
    if (!part || part === ".") continue
    if (part !== "..") parts.push(part)
    else if (parts.length) parts.pop()
    else return path
  }
  return parts.join("/")
}

/** Which paths are files of the folder that are there; `list` names the files of a folder. */
export function createFolderProbe(
  list: (folder: string) => Promise<readonly string[]>,
  keepMs = 10_000,
): MarkdownFiles["exists"] {
  const folders = new Map<string, { at: number; names: Promise<ReadonlySet<string>> }>()
  const namesOf = (folder: string) => {
    const kept = folders.get(folder)
    if (kept && Date.now() - kept.at < keepMs) return kept.names
    const names = list(folder).then(
      (got) => new Set(got),
      () => new Set<string>(),
    )
    folders.set(folder, { at: Date.now(), names })
    return names
  }
  return async (paths) => {
    const there = new Set<string>()
    await Promise.all(
      paths.map(async (path) => {
        const tidy = inside(path)
        if (!tidy) return
        const cut = tidy.lastIndexOf("/")
        const [folder, name] = cut < 0 ? ["", tidy] : [tidy.slice(0, cut), tidy.slice(cut + 1)]
        if ((await namesOf(folder)).has(name)) there.add(path)
      }),
    )
    return there
  }
}

const decoded = (href: string) => {
  try {
    return decodeURI(href)
  } catch {
    return href
  }
}

/**
 * The links of a painted text that name files: one to a file that is there opens it in a tab; one
 * to no file becomes its words. A web or anchor link is left as it is.
 */
export async function linkFiles(root: HTMLElement, files: MarkdownFiles) {
  const anchors = [...root.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((a) => {
    const href = a.getAttribute("href") ?? ""
    return href && !href.startsWith("#") && !SCHEME.test(href) && !href.startsWith("//")
  })
  if (!anchors.length) return
  // Until it is known, a link to a file is not one: no press leads the window to an address.
  const named = anchors.map((a) => {
    const path = decoded(a.getAttribute("href")!)
    a.removeAttribute("href")
    a.dataset.mdFile = path
    return path
  })
  const there = await files.exists([...new Set(named)]).catch(() => new Set<string>())
  anchors.forEach((a, i) => {
    const path = named[i]!
    if (!a.parentNode) return
    if (!there.has(path)) return a.replaceWith(...Array.from(a.childNodes))
    a.setAttribute("href", "#")
    a.addEventListener("click", (event) => {
      event.preventDefault()
      files.open(path)
    })
  })
}

/** The probe of a chat's folder, through the server's file listing. */
export function folderProbe(api: () => Pick<OpenCodeClient, "file">, directory: string) {
  return createFolderProbe((folder) =>
    api()
      .file.list({ path: folder, location: { directory } })
      .then((result) => result.data.filter((entry) => entry.type === "file").map((entry) => getFilename(entry.path))),
  )
}

// One workspace's files (#584): the directory tree, the opened files' contents and the file
// search, as the Solid window's file model keeps them, in a plain-TS store. Filesystem events of the
// workspace reload what is open and relist what is shown. The engine watches the branch, not the
// working tree, so a shown file and the open folders are also read again after a tool, a shell
// command, a turn or a revert, and when the window is returned to (#1055).

import { readLocalImage } from "@opencode/app/react-reuse/server-image"
import { fileContent } from "@opencode/app/react-reuse/file-content"
import { createPathHelpers } from "@opencode/app/react-reuse/file-path"
import { invalidateFromWatcher } from "@opencode/app/react-reuse/file-watcher"
import { filesMayHaveChanged } from "@opencode/app/react-reuse/files-changed"
import { isFileNotFoundError, type OpenCodeClient, type OpenCodeEvent } from "@opencode/client/promise"
import { getFilename } from "@opencode/util/path"
import { createStore } from "../../../core/store"

export type FileNode = {
  name: string
  path: string
  absolute: string
  type: "file" | "directory"
  ignored: boolean
}

export type FileContent = NonNullable<ReturnType<typeof fileContent>>

export type FileState = {
  path: string
  name: string
  loaded?: boolean
  loading?: boolean
  notFound?: boolean
  error?: string
  content?: FileContent
}

export type DirState = { expanded: boolean; loaded?: boolean; loading?: boolean; error?: string; children?: string[] }

export type FilesState = {
  file: Record<string, FileState>
  node: Record<string, FileNode>
  dir: Record<string, DirState>
}

export type FilesInput = {
  api: () => OpenCodeClient
  directory: string
  /** A failed read or listing: the toast's title key and the server's message. */
  onError: (kind: "load" | "list", message: string) => void
  formatError: (error: unknown) => string
  /** Whether a file is open in some tab, so a change reloads it even before it was read. */
  isOpen?: (path: string) => boolean
}

const MAX_CONTENT_ENTRIES = 40
/** Events of one step come in a burst: one reading for all of them. */
const REFRESH_DELAY_MS = 200

const sameContent = (a: FileContent | undefined, b: FileContent | undefined) =>
  a === b || JSON.stringify(a) === JSON.stringify(b)

const emptyState = (): FilesState => ({ file: {}, node: {}, dir: { "": { expanded: true } } })

export function createFiles(input: FilesInput) {
  const path = createPathHelpers(() => input.directory)
  const store = createStore<FilesState>(emptyState())
  const reads = new Map<string, Promise<void>>()
  const lists = new Map<string, Promise<void>>()
  // Most recently read last: the oldest contents beyond the limit are dropped and read again later.
  const recent: string[] = []

  const editFile = (file: string, update: (state: FileState) => FileState) =>
    store.set((state) => {
      const current = state.file[file] ?? { path: file, name: getFilename(file) }
      return { ...state, file: { ...state.file, [file]: update(current) } }
    })
  const editDir = (dir: string, update: (state: DirState) => DirState) =>
    store.set((state) => ({ ...state, dir: { ...state.dir, [dir]: update(state.dir[dir] ?? { expanded: false }) } }))

  const remember = (file: string) => {
    const at = recent.indexOf(file)
    if (at !== -1) recent.splice(at, 1)
    recent.push(file)
    while (recent.length > MAX_CONTENT_ENTRIES) {
      const evicted = recent.shift()
      if (evicted) editFile(evicted, (state) => ({ ...state, content: undefined, loaded: false }))
    }
  }

  const load = (raw: string, options?: { force?: boolean }) => {
    const file = path.normalize(raw)
    if (!file) return Promise.resolve()
    if (!options?.force && store.get().file[file]?.loaded) return Promise.resolve()
    const pending = reads.get(file)
    if (pending) return pending
    editFile(file, (state) => ({ ...state, loading: true, error: undefined }))
    const promise = input
      .api()
      .file.read({ path: file, location: { directory: input.directory } })
      .then((data) => {
        // Buff (#451): images, audio, SVG, PDF, video and binaries are not text.
        const content = fileContent(file, data)
        editFile(file, (state) => ({ ...state, loaded: true, loading: false, notFound: false, content }))
        if (content) remember(file)
      })
      .catch((error: unknown) => {
        const notFound = isFileNotFoundError(error)
        editFile(file, (state) => ({
          ...state,
          loading: false,
          notFound,
          error: input.formatError(error),
          ...(notFound ? { loaded: false, content: undefined } : {}),
        }))
        input.onError("load", input.formatError(error))
      })
      .finally(() => reads.delete(file))
    reads.set(file, promise)
    return promise
  }

  // A shown file read again in the background: no loading note, no toast, and the store changes
  // only when the disk's content did — the reader's place and selection stay.
  const revalidate = (raw: string) => {
    const file = path.normalize(raw)
    const known = store.get().file[file]
    if (!file || reads.has(file) || !(known?.loaded || known?.notFound)) return Promise.resolve()
    const promise = input
      .api()
      .file.read({ path: file, location: { directory: input.directory } })
      .then((data) => {
        const content = fileContent(file, data)
        const current = store.get().file[file]
        if (current?.loaded && sameContent(current.content, content)) return
        editFile(file, (state) => ({ ...state, loaded: true, loading: false, notFound: false, error: undefined, content }))
        if (content) remember(file)
      })
      .catch((error: unknown) => {
        if (!isFileNotFoundError(error) || store.get().file[file]?.notFound) return
        editFile(file, (state) => ({
          ...state,
          loading: false,
          loaded: false,
          notFound: true,
          content: undefined,
          error: input.formatError(error),
        }))
      })
      .finally(() => reads.delete(file))
    reads.set(file, promise)
    return promise
  }

  // The files on screen, by how many views show each.
  const shown = new Map<string, number>()
  const refresh = () => {
    for (const file of shown.keys()) void revalidate(file)
    for (const [dir, state] of Object.entries(store.get().dir)) {
      if (state.loaded && state.expanded) void listDir(dir, { force: true, quiet: true })
    }
  }
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  const refreshSoon = () => {
    refreshTimer ??= setTimeout(() => {
      refreshTimer = undefined
      refresh()
    }, REFRESH_DELAY_MS)
  }

  const listDir = (raw: string, options?: { force?: boolean; quiet?: boolean }) => {
    const dir = path.normalizeDir(raw)
    if (!options?.force && store.get().dir[dir]?.loaded) return Promise.resolve()
    const pending = lists.get(dir)
    if (pending) return pending
    editDir(dir, (state) => ({ ...state, loading: true, error: undefined }))
    const promise = input
      .api()
      .file.list({ path: dir, location: { directory: input.directory } })
      .then((result) => {
        const nodes: FileNode[] = result.data.map((entry) => ({
          ...entry,
          name: getFilename(entry.path),
          absolute: `${input.directory}/${entry.path}`,
          ignored: false,
        }))
        store.set((state) => applyListing(state, dir, nodes))
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : input.formatError(error)
        editDir(dir, (state) => ({ ...state, loading: false, error: message }))
        if (!options?.quiet) input.onError("list", message)
      })
      .finally(() => lists.delete(dir))
    lists.set(dir, promise)
    return promise
  }

  const search = (query: string, type: "file" | undefined, options?: { limit?: number; signal?: AbortSignal }) =>
    input
      .api()
      .file.find(
        { location: { directory: input.directory }, query, type, limit: options?.limit },
        { signal: options?.signal },
      )
      .then(
        (result) => result.data.map((entry) => path.normalize(entry.path)),
        (error: unknown) => {
          if (options?.signal?.aborted) throw error
          return [] as string[]
        },
      )

  const handle = (event: OpenCodeEvent) => {
    if (event.type !== "filesystem.changed") {
      if (filesMayHaveChanged(event.type)) refreshSoon()
      return
    }
    if (event.location?.directory !== undefined && event.location.directory !== input.directory) return
    invalidateFromWatcher(event, {
      normalize: path.normalize,
      hasFile: (file) => Boolean(store.get().file[file]),
      isOpen: input.isOpen,
      loadFile: (file) => void load(file, { force: true }),
      node: (file) => store.get().node[file],
      isDirLoaded: (dir) => Boolean(store.get().dir[dir]?.loaded),
      refreshDir: (dir) => void listDir(dir, { force: true }),
    })
  }

  return {
    store,
    directory: input.directory,
    /** The files of a folder by name, for the links of a previewed document (#1048). */
    fileNames: (folder: string): Promise<string[]> =>
      input
        .api()
        .file.list({ path: folder, location: { directory: input.directory } })
        .then((result) => result.data.filter((entry) => entry.type === "file").map((entry) => getFilename(entry.path))),
    /** A picture a previewed document names (#1047); undefined — not a picture. */
    readPicture: (file: string, signal: AbortSignal): Promise<Blob | undefined> =>
      readLocalImage(input.api(), input.directory, file, signal),
    normalize: path.normalize,
    /** A directory key as the tree keeps it (Windows separators and a trailing one folded). */
    normalizeDir: path.normalizeDir,
    tab: path.tab,
    pathFromTab: path.pathFromTab,
    load,
    handle,
    /**
     * A view shows this file: it is read now — an opened tab is not older than the disk — and
     * again whenever the files may have changed, until the returned function is called.
     */
    show: (raw: string) => {
      const file = path.normalize(raw)
      shown.set(file, (shown.get(file) ?? 0) + 1)
      const known = store.get().file[file]
      // A tab the window came back with was never read: read it as an opened one.
      void (known?.loaded || known?.notFound ? revalidate(file) : load(file))
      return () => {
        const left = (shown.get(file) ?? 1) - 1
        if (left > 0) shown.set(file, left)
        else shown.delete(file)
      }
    },
    /** Read again what is on screen: the window was returned to. */
    refresh,
    get: (raw: string) => store.get().file[path.normalize(raw)],
    /** The raw bytes, for players that read a file when shown (PDF, video). */
    readBytes: (raw: string) =>
      input.api().file.read({ path: path.normalize(raw), location: { directory: input.directory } }),
    tree: {
      list: listDir,
      refresh: (dir: string) => listDir(dir, { force: true }),
      expand: (raw: string, behavior?: { list?: boolean }) => {
        const dir = path.normalizeDir(raw)
        editDir(dir, (state) => ({ ...state, expanded: true }))
        if (behavior?.list !== false) void listDir(dir)
      },
      collapse: (raw: string) => editDir(path.normalizeDir(raw), (state) => ({ ...state, expanded: false })),
    },
    searchFiles: (query: string, options?: { limit?: number; signal?: AbortSignal }) => search(query, "file", options),
    searchFilesAndDirectories: (query: string) => search(query, undefined),
  }
}

export type Files = ReturnType<typeof createFiles>

/** Replace a directory's children, dropping removed entries and everything under removed folders. */
export function applyListing(state: FilesState, dir: string, nodes: FileNode[]): FilesState {
  const previous = state.dir[dir]?.children ?? []
  const next = new Set(nodes.map((node) => node.path))
  const removedDirs = previous.filter((child) => !next.has(child) && state.node[child]?.type === "directory")
  const removed = new Set(previous.filter((child) => !next.has(child)))
  const node = Object.fromEntries(
    Object.entries(state.node).filter(
      ([key]) => !removed.has(key) && !removedDirs.some((folder) => key.startsWith(folder + "/")),
    ),
  )
  nodes.forEach((item) => (node[item.path] = item))
  const current = state.dir[dir] ?? { expanded: false }
  return {
    ...state,
    node,
    dir: { ...state.dir, [dir]: { ...current, loaded: true, loading: false, children: [...next] } },
  }
}

/** The loaded children of a directory, in listing order. */
export function childrenOf(state: FilesState, dir: string) {
  return (state.dir[dir]?.children ?? []).flatMap((id) => {
    const node = state.node[id]
    return node ? [node] : []
  })
}

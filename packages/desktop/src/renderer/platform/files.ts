import type { Platform } from "@opencode/app/desktop"
import type { PickedAttachment } from "@opencode/app-react"
import type { FilePickerOptions } from "../../shared/ipc-contract"
import type { ElectronAPI } from "../api-types"

// How a picked file crosses from the main process: its start tells the type, the whole goes in
// pieces, so a file of any size passes (#1294).
const HEAD_BYTES = 4096
const PIECE_BYTES = 8 * 1024 * 1024

type DesktopOS = Extract<Platform, { platform: "desktop" }>["os"]
type DesktopFileAPI = Pick<
  ElectronAPI,
  | "openDirectoryPicker"
  | "openFilePicker"
  | "readPickedFile"
  | "releasePickedFiles"
  | "getPathForFile"
  | "saveFile"
  | "openExternal"
  | "openLocalFile"
  | "resolveAppPath"
  | "openPath"
  | "revealPath"
  | "readClipboardImage"
  | "writeClipboardText"
>

export function createDesktopFiles(api: DesktopFileAPI, os: DesktopOS) {
  const attachmentPaths = new WeakMap<File, string>()
  const openDirectoryPickerDialog: Extract<Platform, { platform: "desktop" }>["openDirectoryPickerDialog"] = async (
    options,
  ) => {
    return api.openDirectoryPicker({
      multiple: options?.multiple ?? false,
      title: options?.title,
    })
  }
  const pickAttachments = async (options: FilePickerOptions, onPicked: (picked: PickedAttachment) => Promise<unknown>) => {
    const result = await api.openFilePicker(options)
    if (!result) return
    const piece = (path: string, offset: number, length: number) =>
      api.readPickedFile(result.token, path, { offset, length })
    try {
      for (const { path, name, size } of result.files)
        await onPicked({
          path,
          name,
          size,
          head: () => piece(path, 0, HEAD_BYTES),
          async read() {
            const parts: Blob[] = []
            for (let offset = 0; offset < size; offset += PIECE_BYTES)
              parts.push(new Blob([await piece(path, offset, PIECE_BYTES)]))
            const file = new File(parts, name)
            attachmentPaths.set(file, path)
            return file
          },
        })
    } finally {
      await api.releasePickedFiles(result.token)
    }
  }
  const openAttachmentPickerDialog: NonNullable<Platform["openAttachmentPickerDialog"]> = (options, onFile) =>
    pickAttachments(
      {
        multiple: options?.multiple ?? false,
        title: options?.title,
        defaultPath: options?.defaultPath,
        extensions: options?.extensions,
      },
      async (picked) => onFile(await picked.read()),
    )

  return {
    openDirectoryPickerDialog,
    openAttachmentPickerDialog,
    pickAttachments,
    getPathForFile: (file: File) => attachmentPaths.get(file) ?? api.getPathForFile(file),
    saveFile: (options: { title?: string; defaultPath?: string }, content: string) =>
      api.saveFile({ title: options.title, defaultPath: options.defaultPath }, content),
    openExternal: (url: string) => api.openExternal(url),
    openLocalFile: (url: string) => api.openLocalFile(url),
    async openPath(path: string, app?: string) {
      // The system's opener does not throw: it answers with the reason, in words, when it could
      // not open. That reason is a failure for whoever asked (#972) — a toast, not silence.
      const said = (reason: string | undefined) => {
        if (reason) throw new Error(reason)
      }
      if (os !== "windows") return said(await api.openPath(path, app))
      const resolvedApp = app ? await api.resolveAppPath(app).catch(() => null) : null
      said(await api.openPath(path, resolvedApp ?? undefined))
    },
    async revealPath(path: string) {
      return api.revealPath(path)
    },
    async readClipboardImage() {
      const image = await api.readClipboardImage().catch(() => null)
      if (!image) return null
      return new File([new Blob([image.buffer], { type: "image/png" })], `pasted-image-${Date.now()}.png`, {
        type: "image/png",
      })
    },
    writeClipboardText(text: string) {
      return api.writeClipboardText(text)
    },
  }
}

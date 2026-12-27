import { describe, expect, test } from "bun:test"
import { createDesktopFiles } from "./files"

function fileApi(events: string[]) {
  return {
    openDirectoryPicker: async () => null,
    openFilePicker: async () => ({
      token: "selection",
      files: [
        { path: "C:\\first.txt", name: "first.txt", size: 5 },
        { path: "C:\\second.txt", name: "second.txt", size: 6 },
      ],
    }),
    readPickedFile: async (_token: string, path: string) => {
      events.push(`read:${path}`)
      return new TextEncoder().encode(path).buffer
    },
    releasePickedFiles: async (token: string) => {
      events.push(`release:${token}`)
    },
    getPathForFile: () => "fallback",
    saveFile: async () => false,
    openExternal: () => {},
    openLocalFile: () => {},
    resolveAppPath: async () => null,
    openPath: async () => undefined,
    revealPath: async () => false,
    readClipboardImage: async () => null,
    writeClipboardText: async (text: string) => {
      events.push(`clipboard:${text}`)
    },
  }
}

describe("desktop attachment files", () => {
  test("reads selected files sequentially and releases the token", async () => {
    const events: string[] = []
    const files = createDesktopFiles(fileApi(events), "windows")

    await files.openAttachmentPickerDialog({}, async (file) => {
      events.push(`file:${file.name}`)
    })

    expect(events).toEqual([
      "read:C:\\first.txt",
      "file:first.txt",
      "read:C:\\second.txt",
      "file:second.txt",
      "release:selection",
    ])
  })

  test("a large file is handed over unread; reading it goes in pieces (#1294)", async () => {
    const size = 20 * 1024 * 1024 + 1
    const pieces: { offset: number; length: number }[] = []
    const files = createDesktopFiles(
      {
        ...fileApi([]),
        openFilePicker: async () => ({ token: "selection", files: [{ path: "C:\\part.prt", name: "part.prt", size }] }),
        readPickedFile: async (_token: string, _path: string, piece: { offset: number; length: number }) => {
          pieces.push(piece)
          return new ArrayBuffer(Math.min(piece.length, size - piece.offset))
        },
      },
      "windows",
    )

    await files.pickAttachments({}, async (picked) => {
      expect(picked).toMatchObject({ path: "C:\\part.prt", name: "part.prt", size })
      expect(pieces).toEqual([])
      const file = await picked.read()
      expect(file.size).toBe(size)
      expect(files.getPathForFile(file)).toBe("C:\\part.prt")
    })
    expect(pieces.map((piece) => piece.offset)).toEqual([0, 8 * 1024 * 1024, 16 * 1024 * 1024])
  })

  test("releases the token when a selected file callback fails", async () => {
    const events: string[] = []
    const files = createDesktopFiles(fileApi(events), "windows")

    await expect(
      files.openAttachmentPickerDialog({}, async () => {
        throw new Error("attachment rejected")
      }),
    ).rejects.toThrow("attachment rejected")
    expect(events.at(-1)).toBe("release:selection")
  })

  test("writes clipboard text through the native desktop API", async () => {
    const events: string[] = []
    const files = createDesktopFiles(fileApi(events), "windows")

    await files.writeClipboardText("ses_123")

    expect(events).toEqual(["clipboard:ses_123"])
  })
})

describe("opening a path with the system", () => {
  test("the system's reason for not opening is a failure, not silence", async () => {
    const refusing = { ...fileApi([]), openPath: async () => "No application is associated with the file" }
    for (const os of ["linux", "windows"] as const) {
      const files = createDesktopFiles(refusing, os)
      await expect(files.openPath("/tmp/a.xyz")).rejects.toThrow("No application is associated")
    }
    // An opened path says nothing.
    await expect(createDesktopFiles(fileApi([]), "linux").openPath("/tmp/a.txt")).resolves.toBeUndefined()
  })
})

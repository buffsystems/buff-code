import { expect, test } from "bun:test"
import type { ComposerDraft } from "../draft/draft"
import { createAttachments } from "./attachments"

const MB = 1024 * 1024

/** Picks one file through the native picker; what the draft got and whether the file was read whole. */
async function pick(input: { size: number; local: boolean }) {
  const attached: Parameters<ComposerDraft["attach"]>[0][] = []
  const errors: unknown[] = []
  let read = false
  let uploaded = false
  let done: Promise<unknown> = Promise.resolve()
  const attachments = createAttachments({
    draft: { current: () => [], attach: (part: (typeof attached)[number]) => attached.push(part) } as unknown as ComposerDraft,
    locale: () => "en",
    destination: () => ({
      input: { image: true, pdf: true },
      local: input.local,
      upload: async () => {
        uploaded = true
        return "/server/part.prt"
      },
    }),
    directory: () => "/project",
    getPathForFile: () => "/home/part.prt",
    picker: (_options, onPicked) => {
      const picked = {
        path: "/home/part.prt",
        name: "part.prt",
        size: input.size,
        head: async () => new Uint8Array([0, 1, 2]).buffer,
        read: async () => {
          read = true
          return new File([new Uint8Array([0, 1, 2])], "part.prt")
        },
      }
      const run = onPicked(picked).then(() => undefined)
      done = run
      return run
    },
    isDialogActive: () => false,
    focusEditor: () => {},
    setDragging: () => {},
    duplicate: () => {},
    onError: (error) => errors.push(error),
    onUploadError: (error) => errors.push(error),
  })
  attachments.pick(() => {})
  await done
  await Bun.sleep(0)
  expect(errors).toEqual([])
  return { attached, read, uploaded }
}

test("a large file on this computer goes as its path, unread (#1294)", async () => {
  const result = await pick({ size: 500 * MB, local: true })
  expect(result.attached).toMatchObject([
    { type: "path", filename: "part.prt", path: "/home/part.prt", mime: "application/octet-stream" },
  ])
  expect(result.read).toBe(false)
})

test("a small file is read, for its preview", async () => {
  const result = await pick({ size: 3, local: true })
  expect(result.attached).toMatchObject([{ type: "path", path: "/home/part.prt" }])
  expect(result.read).toBe(true)
})

test("a large file for a server elsewhere is read and uploaded", async () => {
  const result = await pick({ size: 500 * MB, local: false })
  expect(result.uploaded).toBe(true)
  expect(result.attached).toMatchObject([{ type: "path", path: "/server/part.prt" }])
})

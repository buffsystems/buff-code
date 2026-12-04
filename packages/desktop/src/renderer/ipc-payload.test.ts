import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { FilesOpenDirectoryPicker, FilesOpenPath, FilesSaveFile } from "../shared/ipc-rpc/files"
import { wirePayload } from "./ipc-payload"

// The main process decodes every request with the contract's JSON codec, where an optional field
// is an absent key: `undefined` there is a defect, «Desktop IPC handler failed» (#1094).
const decode = (rpc: { readonly payloadSchema: Schema.Top }, payload: unknown) =>
  Schema.decodeUnknownSync(Schema.toCodecJson(rpc.payloadSchema as Schema.Codec<unknown, unknown>))(payload)

describe("wirePayload", () => {
  test("Open without an app reaches the main process", () => {
    const payload = wirePayload({ path: "/a/презентация.pdf", application: undefined })
    expect(payload).toEqual({ path: "/a/презентация.pdf" })
    expect(decode(FilesOpenPath, payload)).toEqual({ path: "/a/презентация.pdf" })
  })

  test("optional fields of nested options are dropped too", () => {
    const save = wirePayload({ options: { title: undefined, defaultPath: "/a" }, content: "x" })
    expect(decode(FilesSaveFile, save)).toEqual({ options: { defaultPath: "/a" }, content: "x" })
    expect(decode(FilesOpenDirectoryPicker, wirePayload({ options: undefined }))).toEqual({})
  })

  test("keeps bytes, arrays, null and false as they are", () => {
    const bytes = new Uint8Array([1, 2, 3])
    const payload = wirePayload({ data: bytes, list: ["a", "b"], none: null, off: false, zero: 0 })
    expect(payload).toEqual({ data: bytes, list: ["a", "b"], none: null, off: false, zero: 0 })
    expect((payload as { data: unknown }).data).toBe(bytes)
  })
})

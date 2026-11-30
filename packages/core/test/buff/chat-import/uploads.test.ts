import { afterAll, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { ChatImportUploads } from "../../../src/buff/chat-import/index"

const dir = await mkdtemp(path.join(tmpdir(), "uploads-"))
afterAll(() => rm(dir, { recursive: true, force: true }))
const b64 = (s: string) => Buffer.from(s).toString("base64")

describe("архив частями (#973)", () => {
  test("части — в один файл по порядку; взять можно только целиком загруженный, один раз", async () => {
    const up = ChatImportUploads.uploads(dir, () => 1000)
    await up.put({ id: "u1", seq: 0, of: 2, name: "export.zip", data: b64("hello ") })
    await expect(up.take("u1")).rejects.toThrow("did not upload completely")
    await up.put({ id: "u1", seq: 1, of: 2, data: b64("world") })
    const file = await up.take("u1")
    expect(file.endsWith("u1.zip")).toBe(true)
    expect(await readFile(file, "utf8")).toBe("hello world")
    await expect(up.take("u1")).rejects.toThrow("did not upload completely")
  })

  test("часть не по порядку, больше предела, чужой id — отказ", async () => {
    const up = ChatImportUploads.uploads(dir, () => 8)
    await up.put({ id: "u2", seq: 0, of: 3, data: b64("ab") })
    await expect(up.put({ id: "u2", seq: 2, of: 3, data: b64("cd") })).rejects.toThrow("did not upload completely")
    await up.put({ id: "u3", seq: 0, of: 2, data: b64("12345") })
    await expect(up.put({ id: "u3", seq: 1, of: 2, data: b64("6789") })).rejects.toThrow("larger than")
    await expect(up.put({ id: "../x", seq: 0, of: 1, data: "" })).rejects.toThrow("A wrong part")
  })

  test("брошенная загрузка удаляется", async () => {
    let clock = 0
    const up = ChatImportUploads.uploads(
      dir,
      () => 1000,
      () => clock,
    )
    await up.put({ id: "u4", seq: 0, of: 2, data: b64("a") })
    clock = 31 * 60_000
    await up.put({ id: "u5", seq: 0, of: 1, data: b64("b") })
    await expect(up.put({ id: "u4", seq: 1, of: 2, data: b64("c") })).rejects.toThrow("did not upload completely")
  })
})

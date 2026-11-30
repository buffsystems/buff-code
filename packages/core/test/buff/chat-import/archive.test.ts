import { afterAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { makeZip } from "./make-zip"
import { ChatImportArchive } from "../../../src/buff/chat-import/index"

const dir = await mkdtemp(path.join(tmpdir(), "chat-import-"))
afterAll(() => rm(dir, { recursive: true, force: true }))

describe("архив выгрузки (#973)", () => {
  test("zip: оглавление и файлы, сжатые и нет, с кириллицей в имени", async () => {
    const zip = path.join(dir, "export.zip")
    await writeFile(
      zip,
      makeZip(
        {
          "conversations.json": JSON.stringify([{ title: "Привет" }]).repeat(50),
          "фото.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
        },
        ["фото.png"],
      ),
    )
    const archive = await ChatImportArchive.openArchive(zip)
    try {
      expect(archive.names().toSorted()).toEqual(["conversations.json", "фото.png"])
      expect(await archive.text("conversations.json")).toContain('"Привет"')
      expect([...(await archive.bytes("фото.png"))]).toEqual([0x89, 0x50, 0x4e, 0x47])
      await expect(archive.bytes("нет.json")).rejects.toThrow("No нет.json")
    } finally {
      await archive.close()
    }
  })

  test("одиночный JSON — архив из одного файла", async () => {
    const file = path.join(dir, "deepseek.json")
    await writeFile(file, "[]")
    const archive = await ChatImportArchive.openArchive(file)
    expect(archive.names()).toEqual(["deepseek.json"])
    expect(await archive.text("deepseek.json")).toBe("[]")
    await archive.close()
  })
})

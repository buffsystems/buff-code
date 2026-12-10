// Файл выгрузки чата (#1122): имя и тип по формату; в PDF — картинки, приложенные и отданные агентом.
import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffExportPlugin } from "../../../src/buff/export.js"

const ru: BuffI18n.T = (s, p) => BuffI18n.t("ru", s, p)
// PNG 1×1.
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
const directory = mkdtempSync(path.join(tmpdir(), "export-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
writeFileSync(path.join(directory, "cat.png"), Buffer.from(png, "base64"))

const sent = (file: string) => ({
  type: "tool",
  name: "send_file",
  state: { status: "completed", metadata: { sent: { file, name: path.basename(file), mime: "image/png", bytes: 70 } } },
})
const chat = (files: object[]) => ({ info: { title: "Кот" }, messages: [{ type: "assistant", content: files }] })
const images = (data: string) =>
  Buffer.from(data, "base64")
    .toString("latin1")
    .match(/\/Subtype \/Image/g)?.length ?? 0

describe("fileOf", () => {
  test("Markdown as UTF-8 text under the chat's title", async () => {
    const file = await BuffExportPlugin.fileOf(chat([{ type: "text", text: "Мяу" }]), {
      format: "md",
      t: ru,
      directory,
    })
    expect(file.name).toBe("Кот.md")
    expect(file.mime).toBe("text/markdown")
    expect(Buffer.from(file.data, "base64").toString("utf8")).toBe("# Кот\n\n## Buff Code\n\nМяу\n")
  })

  test("PDF embeds a picture the agent sent — by the chat folder's path or an absolute one; a missing file is its name", async () => {
    const relative = await BuffExportPlugin.fileOf(chat([sent("cat.png")]), { format: "pdf", t: ru, directory })
    expect(relative.name).toBe("Кот.pdf")
    expect(relative.mime).toBe("application/pdf")
    expect(Buffer.from(relative.data, "base64").subarray(0, 5).toString()).toBe("%PDF-")
    expect(images(relative.data)).toBeGreaterThan(0)
    const absolute = await BuffExportPlugin.fileOf(chat([sent(path.join(directory, "cat.png"))]), {
      format: "pdf",
      t: ru,
      directory: "/nowhere",
    })
    expect(images(absolute.data)).toBeGreaterThan(0)
    const gone = await BuffExportPlugin.fileOf(chat([sent("gone.png")]), { format: "pdf", t: ru, directory })
    expect(images(gone.data)).toBe(0)
  })
})

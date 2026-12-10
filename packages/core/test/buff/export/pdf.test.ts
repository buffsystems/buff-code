// PDF-выгрузка чата (#1122): документ из кусков чата — шрифтами дизайн-системы, с картинками.
import { describe, expect, test } from "bun:test"
import { BuffExport } from "@opencode/schema/buff-export"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffExportPdf } from "../../../src/buff/export/pdf.js"
import { BuffExportPdfDoc } from "../../../src/buff/export/pdf-doc.js"

const ru: BuffI18n.T = (s, p) => BuffI18n.t("ru", s, p)
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

export const chat = {
  info: { title: "Меню на неделю ✓" },
  messages: [
    {
      type: "user",
      text: "Собери **меню** 🙂",
      files: [{ name: "фото.png", mime: "image/png", data: png }],
      time: { created: 1 },
    },
    {
      type: "assistant",
      content: [
        { type: "reasoning", text: "Сначала *цены*." },
        {
          type: "tool",
          name: "bash",
          state: { status: "completed", input: { command: "ls" }, content: [{ type: "text", text: "a.txt ✗" }] },
        },
        {
          type: "text",
          text: "## План\n\n1. Пн — суп\n2. Вт — `плов`\n\n| День | Блюдо |\n|---|---|\n| Пн | Суп |\n\n> Цитата\n\n```ts\nconst x = 1\n```\n\n- [x] купить ⚠️",
        },
      ],
      time: { created: 2 },
    },
  ],
}

describe("render", () => {
  test("a chat with the work, a picture, a table, code and signs outside the main font comes out a PDF", async () => {
    const pieces = BuffExport.pieces(chat, { work: true })
    const bytes = await BuffExportPdf.render((fonts, font) =>
      BuffExportPdfDoc.document(
        {
          title: BuffExport.titleOf(chat),
          pieces,
          t: ru,
          fonts,
          picture: (picture) =>
            "data" in picture
              ? { uri: `data:${picture.mime};base64,${picture.data}`, size: { width: 1, height: 1 } }
              : undefined,
        },
        font,
      ),
    )
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-")
    expect(bytes.length).toBeGreaterThan(10_000)
    if (process.env.PDF_OUT) await Bun.write(process.env.PDF_OUT, bytes)
  })
})

// PDF-выгрузка чата (#1122) описанием документа: те же куски, что у Markdown, — узлами страницы.
import { describe, expect, test } from "bun:test"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffExportMarkdown } from "../../../src/buff/export/markdown-nodes.js"
import { BuffExportPdfDoc } from "../../../src/buff/export/pdf-doc.js"

const ru: BuffI18n.T = (s, p) => BuffI18n.t("ru", s, p)
// Шрифт кода — отдельным узлом, остальной текст — строкой: так видно, где какой шрифт.
const fonts: BuffExportMarkdown.Fonts = { split: (text, mono) => (mono ? [{ text, font: "Mono" }] : [text]) }
const flat = (node: unknown): string => JSON.stringify(node)

describe("markdown nodes", () => {
  test("bold, italics and inline code keep their marks; links keep the address", () => {
    const [paragraph] = BuffExportMarkdown.nodes("a **b** _c_ `d` [e](https://x.y)", fonts)
    expect(paragraph).toMatchObject({
      text: [
        "a ",
        { text: "b", bold: true },
        " ",
        { text: "c", italics: true },
        " ",
        { text: "d", font: "Mono", background: "#f4f4f5" },
        " ",
        { text: "e", link: "https://x.y" },
      ],
    })
  })

  test("a code block keeps every line and its spaces, in the mono font", () => {
    const [block] = BuffExportMarkdown.nodes("```\n  a\n\n  b\n```", fonts)
    expect(flat(block)).toContain('{"text":"  a\\n\\n  b","font":"Mono"}')
  })

  test("a task item carries its mark in the first line; a remote picture stays words and an address", () => {
    expect(flat(BuffExportMarkdown.nodes("- [x] done", fonts))).toContain('"text":["☑ ","done"]')
    expect(flat(BuffExportMarkdown.nodes("![кот](https://x.y/c.png)", fonts))).toContain("кот (https://x.y/c.png)")
  })
})

describe("document", () => {
  const embedded = { uri: "data:image/png;base64,AA==", size: { width: 2000, height: 1000 } }
  const doc = (picture: () => BuffExportPdfDoc.Embedded | undefined) =>
    BuffExportPdfDoc.document(
      {
        title: "Чат",
        t: ru,
        fonts,
        picture,
        pieces: [
          { kind: "who", role: "user" },
          { kind: "file", name: "a.png", picture: { mime: "image/png", data: "AA==" } },
          { kind: "who", role: "assistant" },
          { kind: "thinking", text: "думаю" },
          { kind: "tool", name: "bash", input: "{}", output: ["ok"], error: "упало" },
          { kind: "command", command: "ls", output: "a\n" },
        ],
      },
      "Geist",
    )

  test("the person's and the agent's parts in their words; the work labelled in the person's language", () => {
    const text = flat(doc(() => embedded))
    for (const word of ["Вы", "Buff Code", "Рассуждения", "Инструмент: bash", "Ошибка: упало", "Команда", "$ ls\\na"])
      expect(text).toContain(word)
  })

  test("a picture is drawn within the page with its name under it; one that cannot be embedded is its name", () => {
    const content = (doc(() => embedded) as { content: unknown[] }).content
    expect(content).toContainEqual(expect.objectContaining({ image: embedded.uri, width: expect.any(Number) }))
    const image = content.find((node) => (node as { image?: string }).image) as { width: number }
    expect(image.width).toBeLessThanOrEqual(BuffExportPdfDoc.PAGE.width - BuffExportPdfDoc.PAGE.margin * 2)
    const without = flat(doc(() => undefined))
    expect(without).not.toContain('"image"')
    expect(without).toContain("Файл: a.png")
  })
})

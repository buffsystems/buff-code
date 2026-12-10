export * as BuffExportPdfDoc from "./pdf-doc.js"

import type { BuffExport } from "@opencode/schema/buff-export"
import type { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffExportMarkdown } from "./markdown-nodes.js"
import { BuffExportPictures } from "./pictures.js"

/**
 * PDF-выгрузка чата (#1122) — описанием документа для движка: те же куски, что у Markdown, на
 * странице A4 шрифтами дизайн-системы; приложенные и отданные картинки — внутри документа. Pure.
 */

type Node = BuffExportMarkdown.Node
const { COLORS } = BuffExportMarkdown

export const PAGE = { width: 595.28, height: 841.89, margin: 56 } as const
const CONTENT = { width: PAGE.width - PAGE.margin * 2, height: 600 }

/** Картинка, готовая к встраиванию: адрес data: и её размер в пикселях. */
export interface Embedded {
  readonly uri: string
  readonly size: BuffExportPictures.Size
}

export interface Input {
  readonly title: string
  readonly pieces: readonly BuffExport.Piece[]
  readonly t: BuffI18n.T
  readonly fonts: BuffExportMarkdown.Fonts
  /** Картинка куска, если её можно встроить; нет — в документе её имя. */
  readonly picture: (picture: BuffExport.Picture) => Embedded | undefined
}

const label = (text: string, fonts: BuffExportMarkdown.Fonts, color: string = COLORS.muted): Node => ({
  text: fonts.split(text),
  color,
  fontSize: 9,
  margin: [0, 0, 0, 4],
})

function file(piece: Extract<BuffExport.Piece, { kind: "file" }>, input: Input): Node[] {
  const name = label(input.t("File: {name}", { name: piece.name }), input.fonts)
  const embedded = piece.picture && input.picture(piece.picture)
  if (!embedded) return [name]
  const size = BuffExportPictures.fit(embedded.size, CONTENT)
  return [{ image: embedded.uri, width: size.width, height: size.height, margin: [0, 2, 0, 4] }, name]
}

function piece(item: BuffExport.Piece, input: Input): Node[] {
  const { t, fonts } = input
  switch (item.kind) {
    case "who":
      return [
        {
          text: item.role === "user" ? t("You") : "Buff Code",
          bold: true,
          fontSize: 10,
          color: item.role === "user" ? COLORS.text : COLORS.link,
          margin: [0, 14, 0, 6],
        },
      ]
    case "text":
      return BuffExportMarkdown.nodes(item.text, fonts)
    case "file":
      return file(item, input)
    case "thinking":
      return [
        BuffExportMarkdown.quote([
          { text: t("Thinking"), bold: true, fontSize: 9, margin: [0, 0, 0, 4] },
          ...BuffExportMarkdown.nodes(item.text.trim(), fonts),
        ]),
      ]
    case "tool":
      return [
        label(t("Tool: {name}", { name: item.name }), fonts, COLORS.text),
        ...(item.input ? [BuffExportMarkdown.code(item.input, fonts)] : []),
        ...(item.output.length ? [BuffExportMarkdown.code(item.output.join("\n"), fonts)] : []),
        ...(item.error ? [label(t("Error: {message}", { message: item.error }), fonts, COLORS.error)] : []),
      ]
    case "command":
      return [
        label(t("Command"), fonts, COLORS.text),
        BuffExportMarkdown.code(
          item.output.trimEnd() ? `$ ${item.command}\n${item.output.trimEnd()}` : `$ ${item.command}`,
          fonts,
        ),
      ]
  }
}

/** Документ целиком: заголовок, затем куски в порядке ленты; номера страниц внизу. */
export function document(input: Input, font: string): Node {
  return {
    pageSize: "A4",
    pageMargins: [PAGE.margin, PAGE.margin, PAGE.margin, PAGE.margin],
    info: { title: input.title, creator: "Buff Code", producer: "Buff Code" },
    defaultStyle: { font, fontSize: 10.5, lineHeight: 1.3, color: COLORS.text },
    footer: (page: number, pages: number) => ({
      text: `${page} / ${pages}`,
      alignment: "center",
      fontSize: 8,
      color: COLORS.muted,
      margin: [0, 20, 0, 0],
    }),
    content: [
      { text: input.fonts.split(input.title), bold: true, fontSize: 20, margin: [0, 0, 0, 6] },
      { canvas: [{ type: "line", x1: 0, y1: 0, x2: CONTENT.width, y2: 0, lineWidth: 0.5, lineColor: COLORS.line }] },
      ...input.pieces.flatMap((item) => piece(item, input)),
    ],
  }
}

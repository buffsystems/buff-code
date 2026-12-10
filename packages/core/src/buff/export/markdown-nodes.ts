export * as BuffExportMarkdown from "./markdown-nodes.js"

import { Lexer, type Token, type Tokens } from "marked"
import { BuffExportGlyphs } from "./glyphs.js"

/**
 * Markdown ответа — узлами PDF-документа (#1122): заголовки, абзацы, списки, таблицы, код, цитаты.
 * Текст делится на куски по шрифтам (`Fonts.split`), чтобы знак, которого нет в основном шрифте,
 * взялся из запасного. Pure.
 */

/** Узел документа pdfmake: строка, массив узлов или описание блока. */
export type Node = string | Node[] | { readonly [key: string]: unknown }

export interface Fonts {
  /** Текст кусками со шрифтом каждого куска; `mono` — для кода. */
  readonly split: (text: string, mono?: boolean) => Node[]
}

export const COLORS = {
  text: "#18181b",
  muted: "#71717a",
  line: "#e4e4e7",
  code: "#f4f4f5",
  link: "#2563eb",
  error: "#dc2626",
} as const

type Mark = {
  bold?: boolean
  italics?: boolean
  decoration?: string
  color?: string
  background?: string
  link?: string
  mono?: boolean
}

function styled(fonts: Fonts, text: string, mark: Mark): Node[] {
  const { mono, ...rest } = mark
  const marked = Object.keys(rest).length > 0
  return fonts
    .split(text, mono)
    .map((run) => (typeof run === "string" ? (marked ? { text: run, ...rest } : run) : { ...(run as object), ...rest }))
}

function inline(tokens: readonly Token[] | undefined, fonts: Fonts, mark: Mark = {}): Node[] {
  return (tokens ?? []).flatMap((token): Node[] => {
    switch (token.type) {
      case "strong":
        return inline((token as Tokens.Strong).tokens, fonts, { ...mark, bold: true })
      case "em":
        return inline((token as Tokens.Em).tokens, fonts, { ...mark, italics: true })
      case "del":
        return inline((token as Tokens.Del).tokens, fonts, { ...mark, decoration: "lineThrough" })
      case "codespan":
        return styled(fonts, (token as Tokens.Codespan).text, { ...mark, mono: true, background: COLORS.code })
      case "link": {
        const link = token as Tokens.Link
        return inline(link.tokens, fonts, { ...mark, link: link.href, color: COLORS.link })
      }
      case "image": {
        // Картинка по адресу в тексте ответа: адрес вне машины, выгрузка его не скачивает — подпись и адрес.
        const image = token as Tokens.Image
        return styled(fonts, `${image.text || image.href} (${image.href})`, { ...mark, color: COLORS.muted })
      }
      case "br":
        return ["\n"]
      case "text": {
        const text = token as Tokens.Text
        return text.tokens?.length ? inline(text.tokens, fonts, mark) : styled(fonts, text.text, mark)
      }
      case "escape":
      case "html":
        return styled(fonts, (token as Tokens.Escape).text, mark)
      default:
        return "raw" in token && typeof token.raw === "string" ? styled(fonts, token.raw, mark) : []
    }
  })
}

const HEADING_SIZES = [18, 15, 13, 12, 11, 11]

/** Блок кода: моноширинный шрифт на серой подложке, строки не теряются. */
export function code(text: string, fonts: Fonts): Node {
  return {
    table: { widths: ["*"], body: [[{ text: fonts.split(text, true), fontSize: 8.5, preserveLeadingSpaces: true }]] },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: () => 0,
      fillColor: () => COLORS.code,
      paddingLeft: () => 6,
      paddingRight: () => 6,
      paddingTop: () => 5,
      paddingBottom: () => 5,
    },
    margin: [0, 2, 0, 8],
  }
}

/** Цитата: серая черта слева и приглушённый текст. */
export function quote(body: Node[]): Node {
  return {
    table: { widths: ["*"], body: [[{ stack: body, color: COLORS.muted }]] },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i: number) => (i === 0 ? 2 : 0),
      vLineColor: () => COLORS.line,
      paddingLeft: () => 8,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
    margin: [0, 0, 0, 8],
  }
}

/** Пункт списка; у задачи (`- [x]`) отметка встаёт в начало первой строки. */
function listItem(item: Tokens.ListItem, fonts: Fonts): Node {
  const stack = blocks(
    item.tokens.filter((token) => token.type !== "checkbox"),
    fonts,
    true,
  )
  const [first, ...rest] = stack
  if (!item.task || !first || typeof first !== "object" || Array.isArray(first)) return { stack }
  const mark = fonts.split(item.checked ? "☑ " : "☐ ")
  const text = (first as { text?: Node }).text
  return { stack: [{ ...first, text: [...mark, ...(Array.isArray(text) ? text : text ? [text] : [])] }, ...rest] }
}

function list(token: Tokens.List, fonts: Fonts): Node {
  const items = token.items.map((item) => listItem(item, fonts))
  return token.ordered
    ? { ol: items, start: typeof token.start === "number" ? token.start : 1, margin: [0, 0, 0, 8] }
    : { ul: items, margin: [0, 0, 0, 8] }
}

function table(token: Tokens.Table, fonts: Fonts): Node {
  const cell = (item: Tokens.TableCell, header: boolean) => ({
    text: inline(item.tokens, fonts),
    bold: header,
    alignment: item.align ?? "left",
  })
  return {
    table: {
      headerRows: 1,
      body: [
        token.header.map((item) => cell(item, true)),
        ...token.rows.map((row) => row.map((item) => cell(item, false))),
      ],
    },
    layout: {
      hLineColor: () => COLORS.line,
      vLineColor: () => COLORS.line,
      hLineWidth: () => 0.5,
      vLineWidth: () => 0.5,
    },
    fontSize: 9,
    margin: [0, 2, 0, 8],
  }
}

function block(token: Token, fonts: Fonts, tight: boolean): Node[] {
  switch (token.type) {
    case "heading": {
      const heading = token as Tokens.Heading
      return [
        {
          text: inline(heading.tokens, fonts),
          bold: true,
          fontSize: HEADING_SIZES[heading.depth - 1] ?? 11,
          margin: [0, 6, 0, 4],
        },
      ]
    }
    case "paragraph":
      return [{ text: inline((token as Tokens.Paragraph).tokens, fonts), margin: [0, 0, 0, tight ? 2 : 8] }]
    case "text":
      return [{ text: inline([token], fonts), margin: [0, 0, 0, tight ? 2 : 8] }]
    case "code":
      return [code((token as Tokens.Code).text, fonts)]
    case "blockquote":
      return [quote(blocks((token as Tokens.Blockquote).tokens, fonts))]
    case "list":
      return [list(token as Tokens.List, fonts)]
    case "table":
      return [table(token as Tokens.Table, fonts)]
    case "hr":
      return [
        {
          canvas: [{ type: "line", x1: 0, y1: 0, x2: 483, y2: 0, lineWidth: 0.5, lineColor: COLORS.line }],
          margin: [0, 4, 0, 10],
        },
      ]
    case "html":
      return [{ text: fonts.split((token as Tokens.HTML).text), margin: [0, 0, 0, 8] }]
    case "space":
    case "def":
      return []
    default:
      return "raw" in token && typeof token.raw === "string"
        ? [{ text: fonts.split(token.raw), margin: [0, 0, 0, 8] }]
        : []
  }
}

function blocks(tokens: readonly Token[], fonts: Fonts, tight = false): Node[] {
  return tokens.flatMap((token) => block(token, fonts, tight))
}

/** Markdown текстом — блоками документа. */
export function nodes(markdown: string, fonts: Fonts): Node[] {
  return blocks(new Lexer({ gfm: true }).lex(markdown), fonts)
}

/** Шрифты по цепочкам: основной (или моноширинный для кода), затем запасные — по порядку. */
export function fontsOf(chain: {
  readonly names: readonly string[]
  readonly coverages: readonly BuffExportGlyphs.Coverage[]
  readonly mono: { readonly name: string; readonly coverage: BuffExportGlyphs.Coverage }
}): Fonts {
  const text = chain.coverages
  const mono = [chain.mono.coverage, ...chain.coverages.slice(1)]
  const monoNames = [chain.mono.name, ...chain.names.slice(1)]
  return {
    split: (value, isMono) =>
      BuffExportGlyphs.runs(value, isMono ? mono : text).map((run) =>
        run.font === 0 && !isMono ? run.text : { text: run.text, font: (isMono ? monoNames : chain.names)[run.font] },
      ),
  }
}

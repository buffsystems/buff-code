export * as WordRead from "./read.js"

import { OfficePackage } from "../package.js"
import { OfficeXml } from "../xml.js"
import { WordDocument } from "./document.js"
import { OfficeRuns } from "../runs.js"

/**
 * Документ Word текстом для модели (markdown): заголовки по стилям, списки, таблицы, ссылки,
 * рисунки, отслеживаемые правки (`{+вставка+}`, `{-удаление-}` с автором), комментарии и
 * колонтитулы. Номер абзаца (`¶12`) — тот же, что у `paragraphs()` при правке.
 */

type Element = OfficeXml.Element

interface Context {
  readonly styles: Map<string, string>
  readonly numbering: Map<string, boolean>
  readonly links: Map<string, string>
  readonly authors: Set<string>
  /** Номер абзаца — по тому же списку, что у редактора (`paragraphs()`). */
  readonly numbers: Map<Element, number>
}

export async function read(file: string): Promise<string> {
  const pkg = await OfficePackage.open(file)
  const document = OfficeXml.parse(await pkg.text("word/document.xml"))
  const rels = OfficePackage.relationships(await pkg.text(OfficePackage.relsOf("word/document.xml")))
  const context: Context = {
    styles: pkg.has("word/styles.xml") ? styleNames(await pkg.text("word/styles.xml")) : new Map(),
    numbering: pkg.has("word/numbering.xml") ? orderedLists(await pkg.text("word/numbering.xml")) : new Map(),
    links: new Map(rels.map((rel) => [rel.id, rel.external ? rel.target : OfficePackage.resolve("word/document.xml", rel.target)])),
    authors: new Set(),
    numbers: new Map(WordDocument.topParagraphs(document).map((item, i) => [item, i])),
  }
  const body = OfficeXml.descendants(document, "body")[0]
  const lines = body ? blocks(body, context) : []
  const notes: string[] = []
  for (const kind of ["footnote", "endnote"] as const) {
    const part = `word/${kind}s.xml`
    if (!pkg.has(part)) continue
    for (const note of OfficeXml.descendants(OfficeXml.parse(await pkg.text(part)), kind)) {
      if (OfficeXml.wAttr(note, "type")) continue
      const text = OfficeXml.descendants(note, "p").map((item) => inline(item, context)).join(" ").trim()
      notes.push(`[${kind} ${OfficeXml.wAttr(note, "id")}] ${text}`)
    }
  }
  if (pkg.has("word/comments.xml")) notes.push(...comments(await pkg.text("word/comments.xml")))
  for (const rel of rels.filter((item) => item.type === "header" || item.type === "footer")) {
    const part = OfficePackage.resolve("word/document.xml", rel.target)
    if (!pkg.has(part)) continue
    const text = OfficeXml.descendants(OfficeXml.parse(await pkg.text(part)), "p")
      .map((item) => inline(item, context))
      .filter((line) => line.trim())
      .join(" / ")
    if (text) notes.push(`${rel.type === "header" ? "Header" : "Footer"} (${part}): ${text}`)
  }
  const head = [`# ${file}`, ""]
  if (context.authors.size) head.push(`Tracked changes by: ${[...context.authors].join(", ")} — {+inserted+} {-deleted-}`, "")
  return [...head, ...lines.filter((line, i) => line || lines[i - 1]), ...(notes.length ? ["", "---", ...notes] : [])].join("\n")
}

/** Блоки тела по порядку; содержимое элементов управления (`w:sdt`, оглавление) — как обычные блоки. */
function blocks(parent: Element, context: Context): string[] {
  const lines: string[] = []
  for (const block of OfficeXml.children(parent)) {
    if (block.localName === "p") lines.push(paragraph(block, context))
    else if (block.localName === "tbl") lines.push(...table(block, context), "")
    else if (block.localName === "sdt") lines.push(...blocks(OfficeXml.child(block, "sdtContent") ?? block, context))
    else if (block.localName === "customXml") lines.push(...blocks(block, context))
  }
  return lines
}

function paragraph(element: Element, context: Context): string {
  const index = context.numbers.get(element) ?? "?"
  const properties = OfficeXml.child(element, "pPr")
  const styleId = properties && OfficeXml.child(properties, "pStyle")
  const style = (styleId && context.styles.get(OfficeXml.wAttr(styleId, "val") ?? "")) ?? ""
  const text = inline(element, context)
  const level = style.match(/^heading (\d)$/i)?.[1]
  const list = properties && OfficeXml.child(properties, "numPr")
  let prefix = ""
  if (/^title$/i.test(style)) prefix = "# "
  else if (level) prefix = `${"#".repeat(Math.min(Number(level) + 1, 6))} `
  else if (list) {
    const depth = Number(OfficeXml.wAttr(OfficeXml.child(list, "ilvl") ?? list, "val") ?? 0) || 0
    const ordered = context.numbering.get(`${OfficeXml.wAttr(OfficeXml.child(list, "numId") ?? list, "val")}:${depth}`)
    prefix = `${"  ".repeat(depth)}${ordered ? "1." : "-"} `
  }
  const shownStyle = style && !level && !/^(normal|title|list paragraph)$/i.test(style) ? ` (style: ${style})` : ""
  return text || prefix ? `¶${index} ${prefix}${text}${shownStyle}` : ""
}

function inline(element: Element, context: Context): string {
  let out = ""
  const walk = (node: Element) => {
    for (const item of OfficeXml.children(node)) {
      const name = item.localName
      if (name === "pPr" || name === "rPr") continue
      if (name === "t") out += OfficeRuns.textOf(item)
      else if (name === "delText") out += OfficeRuns.textOf(item)
      else if (name === "tab") out += "\t"
      else if (name === "br" || name === "cr") out += OfficeXml.wAttr(item, "type") === "page" ? " [page break] " : "\n"
      else if (name === "ins" || name === "del" || name === "moveTo" || name === "moveFrom") {
        const author = OfficeXml.wAttr(item, "author")
        if (author) context.authors.add(author)
        const inserted = name === "ins" || name === "moveTo"
        out += inserted ? "{+" : "{-"
        walk(item)
        out += inserted ? "+}" : "-}"
      } else if (name === "hyperlink") {
        const start = out.length
        walk(item)
        const id = item.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? item.getAttribute("r:id")
        const target = id ? context.links.get(id) : undefined
        if (target) out = `${out.slice(0, start)}[${out.slice(start)}](${target})`
      } else if (name === "commentReference") out += `[comment ${OfficeXml.wAttr(item, "id")}]`
      else if (name === "footnoteReference") out += `[footnote ${OfficeXml.wAttr(item, "id")}]`
      else if (name === "drawing" || name === "pict") {
        const blip = OfficeXml.descendants(item, "blip")[0]
        const id = blip?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed") ?? blip?.getAttribute("r:embed")
        const description = OfficeXml.descendants(item, "docPr")[0]?.getAttribute("descr")
        out += `![${description ?? "image"}](${(id && context.links.get(id)) ?? "embedded"})`
      } else walk(item)
    }
  }
  walk(element)
  return out
}

function table(element: Element, context: Context): string[] {
  const rows = OfficeXml.children(element, "tr").map((row) =>
    OfficeXml.children(row, "tc").map((cell) =>
      OfficeXml.children(cell)
        .map((item) =>
          item.localName === "p"
            ? (() => {
                const text = inline(item, context)
                return text ? `¶${context.numbers.get(item) ?? "?"} ${text}` : ""
              })()
            : item.localName === "tbl"
              ? `[nested table: ${table(item, context).filter((line) => !line.startsWith("|---")).join(" ")}]`
              : "",
        )
        .filter(Boolean)
        .join("<br>")
        .replace(/\|/g, "\\|")
        .replace(/\n/g, "<br>"),
    ),
  )
  if (!rows.length) return []
  const width = Math.max(...rows.map((row) => row.length))
  const line = (cells: string[]) => `| ${[...cells, ...Array(width - cells.length).fill("")].join(" | ")} |`
  return [line(rows[0]), `|${Array(width).fill("---").join("|")}|`, ...rows.slice(1).map(line)]
}

function comments(xml: string): string[] {
  return OfficeXml.descendants(OfficeXml.parse(xml), "comment").map((comment) => {
    const text = OfficeXml.descendants(comment, "t")
      .map(OfficeRuns.textOf)
      .join("")
    return `[comment ${OfficeXml.wAttr(comment, "id")}] ${OfficeXml.wAttr(comment, "author") ?? ""}: ${text}`
  })
}

/** Идентификатор стиля → его имя (`Heading1` → `heading 1`): по имени узнаём заголовки в любом языке Word. */
function styleNames(xml: string): Map<string, string> {
  return new Map(
    OfficeXml.descendants(OfficeXml.parse(xml), "style").flatMap((style) => {
      const id = OfficeXml.wAttr(style, "styleId")
      const name = OfficeXml.child(style, "name")
      return id ? [[id, (name && OfficeXml.wAttr(name, "val")) ?? id] as const] : []
    }),
  )
}

/** `numId:уровень` → нумерованный ли список (не маркированный). */
function orderedLists(xml: string): Map<string, boolean> {
  const document = OfficeXml.parse(xml)
  const abstract = new Map(
    OfficeXml.descendants(document, "abstractNum").map((item) => [
      OfficeXml.wAttr(item, "abstractNumId") ?? "",
      new Map(
        OfficeXml.children(item, "lvl").map((level) => [
          OfficeXml.wAttr(level, "ilvl") ?? "0",
          OfficeXml.wAttr(OfficeXml.child(level, "numFmt") ?? level, "val") !== "bullet",
        ]),
      ),
    ]),
  )
  const found = new Map<string, boolean>()
  for (const num of OfficeXml.descendants(document, "num")) {
    const link = OfficeXml.child(num, "abstractNumId")
    const levels = abstract.get((link && OfficeXml.wAttr(link, "val")) ?? "")
    for (const [level, ordered] of levels ?? []) found.set(`${OfficeXml.wAttr(num, "numId")}:${level}`, ordered)
  }
  return found
}

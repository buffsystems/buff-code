export * as PowerPointRead from "./read.js"

import { OfficePackage } from "../package.js"
import { OfficeXml } from "../xml.js"
import { PowerPointDeck } from "./deck.js"

/**
 * Презентация текстом для модели: размер слайда, по каждому слайду — макет, фигуры с именем,
 * видом и положением в дюймах, их текст по абзацам (с уровнем списка), таблицы, диаграммы (вид,
 * заголовок, ряды), подписи картинок и заметки докладчика.
 */

type Element = OfficeXml.Element

const EMU = 914400
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

export async function read(file: string): Promise<string> {
  const deck = await PowerPointDeck.open(file)
  const pkg = deck.pkg
  const size = (await pkg.text("ppt/presentation.xml")).match(/<p:sldSz\b[^>]*>/)?.[0] ?? ""
  const width = Number(OfficePackage.attribute(size, "cx") ?? 0) / EMU
  const height = Number(OfficePackage.attribute(size, "cy") ?? 0) / EMU
  const lines = [`# ${file}`, "", `Slide size: ${inches(width)} × ${inches(height)} in`]
  for (const slide of await deck.slides()) {
    const document = await deck.slide(slide.index)
    const rels = pkg.has(OfficePackage.relsOf(slide.part))
      ? OfficePackage.relationships(await pkg.text(OfficePackage.relsOf(slide.part)))
      : []
    lines.push("", `## Slide ${slide.index} — ${slide.part}${slide.layout ? `, layout "${slide.layout}"` : ""}`)
    const tree = OfficeXml.descendants(document, "spTree")[0]
    if (tree) for (const shape of OfficeXml.children(tree)) lines.push(...(await describe(shape, pkg, slide.part, rels, "")))
    const notes = rels.find((rel) => rel.type === "notesSlide")
    if (notes) {
      const part = OfficePackage.resolve(slide.part, notes.target)
      if (pkg.has(part)) {
        const text = notesText(OfficeXml.parse(await pkg.text(part)))
        if (text) lines.push(`Notes: ${text}`)
      }
    }
  }
  return lines.join("\n")
}

async function describe(
  shape: Element,
  pkg: OfficePackage.Package,
  slide: string,
  rels: OfficePackage.Relationship[],
  indent: string,
): Promise<string[]> {
  const kind = shape.localName
  if (!["sp", "pic", "graphicFrame", "grpSp", "cxnSp"].includes(kind ?? "")) return []
  const properties = OfficeXml.descendants(shape, "cNvPr")[0]
  const name = properties?.getAttribute("name") ?? kind
  const placeholder = OfficeXml.descendants(shape, "ph")[0]
  const role = placeholder ? `placeholder ${placeholder.getAttribute("type") ?? "body"}${placeholder.getAttribute("idx") ? ` #${placeholder.getAttribute("idx")}` : ""}` : label(kind ?? "")
  const head = `${indent}- "${name}" (${role}) ${position(shape)}`
  if (kind === "grpSp") {
    const inner: string[] = [head]
    for (const item of OfficeXml.children(shape)) inner.push(...(await describe(item, pkg, slide, rels, `${indent}  `)))
    return inner
  }
  if (kind === "pic") {
    const alt = properties?.getAttribute("descr")
    return [`${head}${alt ? ` alt: "${alt}"` : " (no alt text)"}`]
  }
  if (kind === "graphicFrame") {
    const table = OfficeXml.descendants(shape, "tbl")[0]
    if (table) return [head, ...tableLines(table, `${indent}  `)]
    const chart = OfficeXml.descendants(shape, "chart")[0]
    const id = chart?.getAttributeNS(R, "id") ?? chart?.getAttribute("r:id")
    const rel = rels.find((item) => item.id === id)
    if (rel) {
      const part = OfficePackage.resolve(slide, rel.target)
      return [`${head} ${pkg.has(part) ? chartSummary(await pkg.text(part), part) : part}`]
    }
    return [head]
  }
  const paragraphs = OfficeXml.descendants(shape, "p")
    .filter((paragraph) => OfficeXml.ancestor(paragraph, "txBody"))
    .map((paragraph) => {
      const level = Number(OfficeXml.child(paragraph, "pPr")?.getAttribute("lvl") ?? 0)
      const text = OfficeXml.descendants(paragraph, "t").map((item) => item.textContent ?? "").join("")
      return text ? `${indent}  ${"  ".repeat(level)}${text}` : ""
    })
    .filter(Boolean)
  return [head, ...paragraphs]
}

function label(kind: string): string {
  return { sp: "shape", pic: "picture", graphicFrame: "frame", grpSp: "group", cxnSp: "connector" }[kind] ?? kind
}

/** Положение фигуры: `@ x,y w×h in`; без своего — «from layout» (заполнитель берёт место у макета). */
function position(shape: Element): string {
  const transform = OfficeXml.children(OfficeXml.child(shape, "spPr") ?? OfficeXml.child(shape, "grpSpPr") ?? shape, "xfrm")[0] ?? OfficeXml.child(shape, "xfrm")
  const offset = transform && OfficeXml.child(transform, "off")
  const extent = transform && OfficeXml.child(transform, "ext")
  if (!offset || !extent) return "@ from layout"
  const n = (element: Element, key: string) => inches(Number(element.getAttribute(key) ?? 0) / EMU)
  return `@ ${n(offset, "x")},${n(offset, "y")} ${n(extent, "cx")}×${n(extent, "cy")} in`
}

function inches(value: number): string {
  return String(Math.round(value * 100) / 100)
}

function tableLines(table: Element, indent: string): string[] {
  const rows = OfficeXml.children(table, "tr").map((row) =>
    OfficeXml.children(row, "tc").map((cell) =>
      OfficeXml.descendants(cell, "p")
        .map((p) => OfficeXml.descendants(p, "t").map((t) => t.textContent ?? "").join(""))
        .filter(Boolean)
        .join("<br>")
        .replace(/\|/g, "\\|"),
    ),
  )
  if (!rows.length) return []
  const width = Math.max(...rows.map((row) => row.length))
  const line = (cells: string[]) => `${indent}| ${[...cells, ...Array(width - cells.length).fill("")].join(" | ")} |`
  return [line(rows[0]), `${indent}|${Array(width).fill("---").join("|")}|`, ...rows.slice(1).map(line)]
}

function chartSummary(xml: string, part: string): string {
  const kinds = [...xml.matchAll(/<c:(\w+Chart)\b/g)].map((match) => match[1]).filter((kind) => kind !== "chart")
  const document = OfficeXml.parse(xml)
  const title = OfficeXml.descendants(OfficeXml.descendants(document, "title")[0] ?? document, "t")
    .map((item) => item.textContent ?? "")
    .join("")
  const series = OfficeXml.descendants(document, "ser").map((item) => {
    const name = OfficeXml.descendants(OfficeXml.child(item, "tx") ?? item, "v")[0]?.textContent
    const values = OfficeXml.descendants(OfficeXml.child(item, "val") ?? OfficeXml.child(item, "yVal") ?? item, "v").map((v) => v.textContent)
    return `${name ?? "series"} [${values.join(", ")}]`
  })
  const categories = OfficeXml.descendants(OfficeXml.descendants(document, "cat")[0] ?? document, "v").map((v) => v.textContent)
  return `chart ${[...new Set(kinds)].join("+")} (${part})${title ? ` "${title}"` : ""}${categories.length && OfficeXml.descendants(document, "cat").length ? ` categories: ${categories.join(", ")};` : ""} series: ${series.join("; ") || "(none — the chart is empty)"}`
}

function notesText(document: OfficeXml.Document): string {
  return OfficeXml.descendants(document, "sp")
    .filter((shape) => OfficeXml.descendants(shape, "ph")[0]?.getAttribute("type") === "body")
    .flatMap((shape) => OfficeXml.descendants(shape, "p").map((p) => OfficeXml.descendants(p, "t").map((t) => t.textContent ?? "").join("")))
    .filter(Boolean)
    .join(" / ")
}

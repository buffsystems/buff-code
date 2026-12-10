export * as PowerPointCheck from "./check.js"

import { OfficeCheck } from "../check.js"
import { OfficePackage } from "../package.js"
import { OfficeXml } from "../xml.js"
import { PowerPointDeck } from "./deck.js"

/**
 * Проверка презентации без рендера: целостность пакета, ошибки диаграмм, из-за которых PowerPoint
 * «восстанавливает» файл, и разметка — фигуры за краем слайда, наложения текстовых рамок, забытый
 * текст-заглушка, невозможная тень. Влезает ли текст в рамку, без рендера не узнать — это видно
 * только на картинке, когда есть LibreOffice.
 */

type Element = OfficeXml.Element

const EMU = 914400

export interface Box {
  readonly name: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly text: string
}

export interface Report {
  readonly status: "ok" | "problems_found"
  readonly slides: number
  readonly problems: string[]
  readonly layout: string[]
}

export async function check(file: string): Promise<Report> {
  const deck = await PowerPointDeck.open(file)
  const pkg = deck.pkg
  const problems = await OfficeCheck.problems(pkg)
  for (const part of pkg.parts().filter((item) => /^ppt\/charts\/chart[^/]*\.xml$/.test(item)))
    problems.push(...chartProblems(part, await pkg.text(part)))
  problems.push(...(await sharedNotes(pkg)))
  const size = (await pkg.text("ppt/presentation.xml")).match(/<p:sldSz\b[^>]*>/)?.[0] ?? ""
  const width = Number(OfficePackage.attribute(size, "cx") ?? 0) / EMU
  const height = Number(OfficePackage.attribute(size, "cy") ?? 0) / EMU
  const layout: string[] = []
  const slides = await deck.slides()
  for (const slide of slides) {
    const document = await deck.slide(slide.index)
    layout.push(...layoutProblems(shapes(document), width, height).map((line) => `slide ${slide.index}: ${line}`))
    for (const shadow of OfficeXml.descendants(document, "outerShdw")) {
      const blur = Number(shadow.getAttribute("blurRad") ?? 0) / EMU
      if (blur > 2) layout.push(`slide ${slide.index}: a shadow is blurred over ${Math.round(blur)} in — an options object shared between two shapes?`)
    }
  }
  return { status: problems.length || layout.length ? "problems_found" : "ok", slides: slides.length, problems, layout }
}

/** Фигуры слайда с собственным положением (в дюймах), группы — с пересчётом координат. */
export function shapes(slide: OfficeXml.Document): Box[] {
  const tree = OfficeXml.descendants(slide, "spTree")[0]
  if (!tree) return []
  const found: Box[] = []
  const walk = (parent: Element, map: (x: number, y: number) => [number, number], scale: [number, number]) => {
    for (const shape of OfficeXml.children(parent)) {
      const transform = frame(shape)
      if (!transform) continue
      const [x, y] = map(transform.x, transform.y)
      const w = transform.w * scale[0]
      const h = transform.h * scale[1]
      if (shape.localName === "grpSp") {
        const child = transform.child
        const sx = child && child.w ? transform.w / child.w : 1
        const sy = child && child.h ? transform.h / child.h : 1
        walk(shape, (cx, cy) => map(transform.x + (cx - (child?.x ?? 0)) * sx, transform.y + (cy - (child?.y ?? 0)) * sy), [scale[0] * sx, scale[1] * sy])
        continue
      }
      const name = OfficeXml.descendants(shape, "cNvPr")[0]?.getAttribute("name") ?? shape.localName ?? "shape"
      found.push({ name, x, y, w, h, text: textOf(shape) })
    }
  }
  walk(tree, (x, y) => [x, y], [1, 1])
  return found
}

function frame(shape: Element) {
  const holder = OfficeXml.child(shape, "spPr") ?? OfficeXml.child(shape, "grpSpPr")
  const transform = holder ? OfficeXml.child(holder, "xfrm") : OfficeXml.child(shape, "xfrm")
  const read = (element: Element | undefined, a: string, b: string) => [Number(element?.getAttribute(a) ?? NaN) / EMU, Number(element?.getAttribute(b) ?? NaN) / EMU]
  if (!transform) return undefined
  const [x, y] = read(OfficeXml.child(transform, "off"), "x", "y")
  const [w, h] = read(OfficeXml.child(transform, "ext"), "cx", "cy")
  if ([x, y, w, h].some(Number.isNaN)) return undefined
  const [cx, cy] = read(OfficeXml.child(transform, "chOff"), "x", "y")
  const [cw, ch] = read(OfficeXml.child(transform, "chExt"), "cx", "cy")
  const child = [cx, cy, cw, ch].some(Number.isNaN) ? undefined : { x: cx, y: cy, w: cw, h: ch }
  return { x, y, w, h, child }
}

function textOf(shape: Element): string {
  return OfficeXml.descendants(shape, "p")
    .filter((paragraph) => OfficeXml.ancestor(paragraph, "txBody"))
    .map((paragraph) => OfficeXml.descendants(paragraph, "t").map((item) => item.textContent ?? "").join(""))
    .join("\n")
}

export function layoutProblems(boxes: Box[], width: number, height: number): string[] {
  const found: string[] = []
  const round = (value: number) => Math.round(value * 100) / 100
  for (const box of boxes) {
    const outside = [
      box.x < -0.01 && `${round(-box.x)} in past the left edge`,
      box.y < -0.01 && `${round(-box.y)} in past the top edge`,
      box.x + box.w > width + 0.01 && `${round(box.x + box.w - width)} in past the right edge`,
      box.y + box.h > height + 0.01 && `${round(box.y + box.h - height)} in past the bottom edge`,
    ].filter(Boolean)
    if (outside.length) found.push(`"${box.name}" is ${outside.join(", ")}`)
    if (/\bx{3,}\b|lorem|ipsum|\bTODO\b|\[insert|click to (add|edit)/i.test(box.text))
      found.push(`"${box.name}" still has placeholder text: "${box.text.slice(0, 60)}"`)
  }
  const texts = boxes.filter((box) => box.text.trim())
  for (const [i, a] of texts.entries())
    for (const b of texts.slice(i + 1)) {
      const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      if (w > 0.05 && h > 0.05) found.push(`text boxes "${a.name}" and "${b.name}" overlap by ${round(w)}×${round(h)} in`)
    }
  return found
}

/** Ошибки XML диаграмм, которые PowerPoint не принимает (перенесено из проверок скилла pptx Anthropic). */
export function chartProblems(part: string, xml: string): string[] {
  const found: string[] = []
  const body = xml.replace(/<c:extLst\b[\s\S]*?<\/c:extLst>/g, "")
  // PptxGenJS с неизвестным типом (`ChartType.column` — такого нет, столбцы — это `bar`) молча
  // пишет диаграмму без графика: PowerPoint показывает пустую рамку.
  if (!/<c:\w+Chart\b/.test(body.replace(/<c:chart>|<c:chartSpace\b/g, "")))
    found.push(`${part}: the chart has no plot (no bar, line, pie… group); the chart type was not recognised — in pptxgenjs use pres.ChartType.bar (vertical columns by default; barDir "bar" for horizontal bars), line, pie, area, doughnut, scatter, bubble, radar — there is no "column"`)
  else if (!/<c:ser>/.test(body)) found.push(`${part}: the chart has no data series; give it at least one series with values`)
  for (const group of body.matchAll(/<c:(bar|bar3D)Chart\b[\s\S]*?<\/c:\1Chart>/g)) {
    const grouping = group[0].match(/<c:grouping\b[^>]*\bval="([^"]+)"/)?.[1]
    if ((grouping === "stacked" || grouping === "percentStacked") && /<c:dLblPos\b[^>]*\bval="outEnd"/.test(group[0]))
      found.push(`${part}: data labels use dLblPos="outEnd" on a ${grouping} bar chart; PowerPoint allows only ctr, inEnd, inBase there`)
  }
  const declared = new Set([...body.matchAll(/<c:(?:catAx|valAx|serAx|dateAx)\b[^>]*>\s*<c:axId\b[^>]*\bval="(-?\d+)"/g)].map((match) => match[1]))
  for (const group of body.matchAll(/<c:(\w+Chart)\b[^>]*>([\s\S]*?)<\/c:\1>/g)) {
    if (group[1] === "pieChart" || group[1] === "doughnutChart" || group[1] === "pie3DChart" || group[1] === "ofPieChart") continue
    const ids = [...group[2].matchAll(/<c:axId\b[^>]*\bval="(-?\d+)"/g)].map((match) => match[1])
    const live = ids.filter((id) => declared.has(id))
    if (live.length < 2)
      found.push(`${part}: <c:${group[1]}> references axes ${ids.join(", ") || "(none)"} of which only ${live.length} are declared; PowerPoint discards the chart. With a secondary axis, give pptxgenjs both valAxes and catAxes, two entries each`)
  }
  for (const match of body.matchAll(/<c:(crossesAt|max|min|majorUnit|minorUnit|logBase)\b[^>]*\bval="([^"]*)"/g))
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(match[2].trim()))
      found.push(`${part}: <c:${match[1]} val="${match[2]}"> is not a number; write a plain number or remove it`)
  const orders = [...body.matchAll(/<c:ser>[\s\S]*?<c:order\b[^>]*\bval="(\d+)"/g)].map((match) => match[1])
  const repeated = [...new Set(orders.filter((value, i) => orders.indexOf(value) !== i))]
  if (repeated.length) found.push(`${part}: several series share <c:order> ${repeated.join(", ")}; number order and idx 0, 1, 2… across all series`)
  const dashes = ["solid", "dot", "dash", "lgDash", "dashDot", "lgDashDot", "lgDashDotDot", "sysDash", "sysDot", "sysDashDot", "sysDashDotDot"]
  for (const match of body.matchAll(/<a:prstDash\b[^>]*\bval="([^"]*)"/g))
    if (!dashes.includes(match[1])) found.push(`${part}: <a:prstDash val="${match[1]}"> is not a dash style; use one of ${dashes.join(", ")}`)
  return found
}

/** Одна часть заметок у двух слайдов — PowerPoint предлагает восстановить файл. */
async function sharedNotes(pkg: OfficePackage.Package): Promise<string[]> {
  const owners = new Map<string, string[]>()
  for (const rels of pkg.parts().filter((part) => /^ppt\/slides\/_rels\/[^/]+\.rels$/.test(part))) {
    const slide = rels.replace(/_rels\/([^/]+)\.rels$/, "$1")
    for (const rel of OfficePackage.relationships(await pkg.text(rels)))
      if (rel.type === "notesSlide") {
        const target = OfficePackage.resolve(slide, rel.target)
        owners.set(target, [...(owners.get(target) ?? []), slide])
      }
  }
  return [...owners]
    .filter(([, slides]) => slides.length > 1)
    .map(([notes, slides]) => `${notes} is the notes part of ${slides.join(", ")}; each slide needs its own`)
}

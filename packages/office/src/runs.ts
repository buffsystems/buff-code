export * as OfficeRuns from "./runs.js"

import { OfficeXml } from "./xml.js"

/**
 * Прогоны абзаца — `w:r` в Word и `a:r` в PowerPoint (локальные имена у них общие: `r`, `t`,
 * `rPr`). Word дробит текст на много прогонов (правки, проверка орфографии), поэтому видимая
 * фраза редко лежит в XML одной строкой. Здесь прогоны с одинаковым оформлением сливаются, а
 * найденная фраза вырезается в свои прогоны — по ним уже ставятся правки и метки. Табуляция и
 * перенос строки внутри прогона — это `\t` и `\n` его текста.
 */

type Element = OfficeXml.Element

const XML_NS = "http://www.w3.org/XML/1998/namespace"
const TEXT = new Set(["t", "delText"])

function drawing(element: Element): boolean {
  return (element.namespaceURI ?? "").includes("drawingml")
}

/**
 * Текст элемента `t`/`delText`, как его рисует приложение: в Word без `xml:space="preserve"` края
 * обрезаны, в DrawingML (PowerPoint) пробелы всегда значимы.
 */
export function textOf(element: Element): string {
  const raw = element.textContent ?? ""
  if (drawing(element)) return raw
  return element.getAttributeNS(XML_NS, "space") === "preserve" || element.getAttribute("xml:space") === "preserve"
    ? raw
    : raw.trim()
}

export function setText(element: Element, text: string): void {
  while (element.firstChild) element.removeChild(element.firstChild)
  const owner = element.ownerDocument
  if (owner) element.appendChild(owner.createTextNode(text))
  if (drawing(element)) return
  if (text !== text.trim()) element.setAttribute("xml:space", "preserve")
  else element.removeAttribute("xml:space")
}

/** Содержимое прогона, которое входит в текст: `t`, `delText`, табуляция, перенос строки. */
function content(item: Element): string | undefined {
  const name = item.localName ?? ""
  if (TEXT.has(name)) return textOf(item)
  if (name === "tab") return "\t"
  if (name === "cr") return "\n"
  if (name === "br") {
    const type = item.getAttribute("w:type") ?? item.getAttribute("type")
    return !type || type === "textWrapping" ? "\n" : undefined
  }
  return undefined
}

/** Прогон, в котором только оформление и текст (с табуляциями и переносами строк). */
export function isPlain(run: Element): boolean {
  return OfficeXml.children(run).every((item) => item.localName === "rPr" || content(item) !== undefined)
}

/** Текст простого прогона. */
export function runText(run: Element): string {
  return OfficeXml.children(run)
    .map((item) => (item.localName === "rPr" ? "" : (content(item) ?? "")))
    .join("")
}

function format(run: Element): string {
  const properties = OfficeXml.child(run, "rPr")
  return properties ? new OfficeXml.XMLSerializer().serializeToString(properties) : ""
}

/** Слить соседние `t` (и соседние `delText`) прогона в один элемент. */
function consolidate(run: Element): void {
  const items = OfficeXml.children(run)
  for (let i = items.length - 1; i > 0; i--) {
    const [left, right] = [items[i - 1], items[i]]
    if (!TEXT.has(right.localName ?? "") || left.localName !== right.localName) continue
    setText(left, textOf(left) + textOf(right))
    OfficeXml.remove(right)
  }
}

/** Разложить прогон на прогоны по одному куску содержимого (текст, табуляция, перенос). */
function explode(run: Element): void {
  consolidate(run)
  const parts = OfficeXml.children(run).filter((item) => item.localName !== "rPr")
  if (parts.length < 2) return
  for (const part of parts.slice(1).reverse()) {
    const copy = run.cloneNode(false) as Element
    const properties = OfficeXml.child(run, "rPr")
    if (properties) copy.appendChild(properties.cloneNode(true))
    copy.appendChild(part)
    run.parentNode?.insertBefore(copy, run.nextSibling)
  }
}

/**
 * Слить соседние простые прогоны с одинаковым оформлением, убрать метки проверки орфографии и
 * атрибуты rsid. Отображение не меняется. Прогоны в разных правках (`w:ins`/`w:del`) не сливаются:
 * у них разные родители. Возвращает, сколько прогонов слито.
 */
export function merge(root: OfficeXml.Node): number {
  for (const marker of OfficeXml.descendants(root, "proofErr")) OfficeXml.remove(marker)
  const runs = OfficeXml.descendants(root, "r")
  for (const run of runs)
    for (const name of [...Array.from({ length: run.attributes.length }, (_, i) => run.attributes.item(i)?.name ?? "")])
      if (/rsid/i.test(name)) run.removeAttribute(name)
  let merged = 0
  for (const run of runs) {
    if (!run.parentNode || !isPlain(run)) continue
    for (let next = nextElement(run); next && next.localName === "r" && isPlain(next) && format(next) === format(run); next = nextElement(run)) {
      for (const item of OfficeXml.children(next).filter((child) => child.localName !== "rPr")) run.appendChild(item)
      OfficeXml.remove(next)
      merged++
    }
    consolidate(run)
  }
  return merged
}

export function nextElement(node: OfficeXml.Node): Element | undefined {
  for (let item = node.nextSibling; item; item = item.nextSibling) {
    if (OfficeXml.isElement(item)) return item
    if (item.nodeType === 3 && (item.nodeValue ?? "").trim()) return undefined
  }
  return undefined
}

/** Разрезать текстовый прогон по смещению в его тексте; возвращает правую часть (вставлена следом). */
export function split(run: Element, offset: number): Element {
  consolidate(run)
  const text = runText(run)
  const right = run.cloneNode(true) as Element
  const leftText = OfficeXml.children(run).find((item) => TEXT.has(item.localName ?? ""))
  const rightText = OfficeXml.children(right).find((item) => TEXT.has(item.localName ?? ""))
  if (leftText) setText(leftText, text.slice(0, offset))
  if (rightText) setText(rightText, text.slice(offset))
  run.parentNode?.insertBefore(right, run.nextSibling)
  return right
}

export type Segment = { readonly run: Element; readonly start: number; readonly end: number }

/** Прямые простые прогоны абзаца с позициями их текста; иной элемент между ними рвёт строку (`\0`). */
export function segments(paragraph: Element): { text: string; segments: Segment[]; breaks: number[] } {
  let text = ""
  const found: Segment[] = []
  const breaks: number[] = []
  for (const item of OfficeXml.children(paragraph)) {
    if (item.localName === "pPr" || ["bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd"].includes(item.localName ?? "")) continue
    if (item.localName === "r" && isPlain(item) && !OfficeXml.children(item, "delText").length) {
      const piece = runText(item)
      found.push({ run: item, start: text.length, end: text.length + piece.length })
      text += piece
      continue
    }
    breaks.push(text.length)
    text += "\u0000"
  }
  return { text, segments: found, breaks }
}

/**
 * Вырезать диапазон [start, end) текста абзаца в отдельные прогоны и вернуть их. Диапазон,
 * пересекающий не простой прогон (правку, ссылку, рисунок), — `undefined`.
 */
export function isolate(paragraph: Element, start: number, end: number): Element[] | undefined {
  if (segments(paragraph).text.slice(start, end).includes("\u0000")) return undefined
  for (const segment of segments(paragraph).segments)
    if (segment.end > start && segment.start < end) explode(segment.run)
  const list = segments(paragraph).segments
  const touched = list.filter((segment) => segment.end > start && segment.start < end)
  if (!touched.length) return undefined
  const first = touched[0]
  const last = touched[touched.length - 1]
  let tail = last.run
  if (last.end > end) split(last.run, end - last.start)
  let head = first.run
  if (first.start < start) {
    head = split(first.run, start - first.start)
    if (first === last) tail = head
  }
  const runs: Element[] = []
  for (let item: Element | undefined = head; item; item = nextElement(item)) {
    if (item.localName === "r") runs.push(item)
    if (item === tail) break
  }
  return runs
}

/** Поставить текст вместо вырезанных прогонов: первый получает его с прежним оформлением, прочие уходят. */
export function replaceRuns(runs: Element[], text: string, element: "t" | "delText" = "t"): Element {
  const [first, ...rest] = runs
  for (const item of OfficeXml.children(first).filter((child) => child.localName !== "rPr")) OfficeXml.remove(item)
  const owner = first.ownerDocument
  if (!owner) throw new Error("a run outside a document")
  const node = owner.createElementNS(first.namespaceURI, `${first.prefix ? `${first.prefix}:` : ""}${element}`)
  setText(node, text)
  first.appendChild(node)
  for (const run of rest) OfficeXml.remove(run)
  return first
}

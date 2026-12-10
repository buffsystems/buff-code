export * as WordComments from "./comments.js"

import { randomInt } from "node:crypto"
import { OfficePackage } from "../package.js"
import { OfficeXml } from "../xml.js"

/**
 * Комментарии Word: сам текст лежит в `word/comments.xml` (+ три части современного Word:
 * ответы, идентификаторы, даты), в теле — метки начала и конца диапазона и ссылка. Здесь
 * создаются недостающие части, связи и типы содержимого, а метки ставятся вокруг фразы. Ответ
 * (`parent`) ставит свои метки внутри меток родителя.
 */

type Element = OfficeXml.Element

const NS = {
  w: OfficeXml.W,
  w14: "http://schemas.microsoft.com/office/word/2010/wordml",
  w15: "http://schemas.microsoft.com/office/word/2012/wordml",
  w16cid: "http://schemas.microsoft.com/office/word/2016/wordml/cid",
  w16cex: "http://schemas.microsoft.com/office/word/2018/wordml/cex",
  mc: "http://schemas.openxmlformats.org/markup-compatibility/2006",
}

const PARTS = [
  {
    part: "word/comments.xml",
    root: "w:comments",
    rel: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
  },
  {
    part: "word/commentsExtended.xml",
    root: "w15:commentsEx",
    rel: "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml",
  },
  {
    part: "word/commentsIds.xml",
    root: "w16cid:commentsIds",
    rel: "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml",
  },
  {
    part: "word/commentsExtensible.xml",
    root: "w16cex:commentsExtensible",
    rel: "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml",
  },
] as const

const hex = () => randomInt(0, 0x7ffffffe).toString(16).toUpperCase().padStart(8, "0")

export async function add(
  pkg: OfficePackage.Package,
  document: OfficeXml.Document,
  runs: Element[],
  text: string,
  options: { author?: string; parent?: number },
): Promise<number> {
  const parts = await ensureParts(pkg)
  const comments = parts["word/comments.xml"]
  const existing = OfficeXml.descendants(comments, "comment")
  const id = existing.reduce((max, item) => Math.max(max, Number(OfficeXml.wAttr(item, "id")) + 1), 0)
  const author = options.author ?? "Author"
  const date = new Date().toISOString().replace(/\.\d+Z$/, "Z")
  const paraId = hex()
  const parent =
    options.parent === undefined
      ? undefined
      : existing.find((item) => OfficeXml.wAttr(item, "id") === String(options.parent))
  if (options.parent !== undefined && !parent) throw new Error(`There is no comment ${options.parent} to reply to.`)
  const parentParaId = parent && paragraphId(parent)

  const comment = element(comments, NS.w, "w:comment", { "w:id": String(id), "w:author": author, "w:date": date, "w:initials": initials(author) })
  const paragraph = element(comments, NS.w, "w:p", { "w14:paraId": paraId, "w14:textId": "77777777" })
  const reference = element(comments, NS.w, "w:r")
  reference.appendChild(style(comments, "CommentReference"))
  reference.appendChild(element(comments, NS.w, "w:annotationRef"))
  const body = element(comments, NS.w, "w:r")
  const t = element(comments, NS.w, "w:t", { "xml:space": "preserve" })
  t.appendChild(comments.createTextNode(text))
  body.appendChild(t)
  paragraph.appendChild(reference)
  paragraph.appendChild(body)
  comment.appendChild(paragraph)
  comments.documentElement?.appendChild(comment)

  const extended = parts["word/commentsExtended.xml"]
  extended.documentElement?.appendChild(
    element(extended, NS.w15, "w15:commentEx", {
      "w15:paraId": paraId,
      ...(parentParaId ? { "w15:paraIdParent": parentParaId } : {}),
      "w15:done": "0",
    }),
  )
  const durable = hex()
  const ids = parts["word/commentsIds.xml"]
  ids.documentElement?.appendChild(element(ids, NS.w16cid, "w16cid:commentId", { "w16cid:paraId": paraId, "w16cid:durableId": durable }))
  const extensible = parts["word/commentsExtensible.xml"]
  extensible.documentElement?.appendChild(
    element(extensible, NS.w16cex, "w16cex:commentExtensible", { "w16cex:durableId": durable, "w16cex:dateUtc": date }),
  )
  for (const item of PARTS) pkg.put(item.part, OfficeXml.serialize(parts[item.part]))

  place(document, runs, id, options.parent)
  return id
}

/** Метки в теле: вокруг вырезанных прогонов, у ответа — внутри меток родителя. */
function place(document: OfficeXml.Document, runs: Element[], id: number, parent: number | undefined) {
  const start = OfficeXml.wElement(document, "commentRangeStart", { id: String(id) })
  const end = OfficeXml.wElement(document, "commentRangeEnd", { id: String(id) })
  const reference = OfficeXml.wElement(document, "r")
  const properties = OfficeXml.wElement(document, "rPr")
  properties.appendChild(OfficeXml.wElement(document, "rStyle", { val: "CommentReference" }))
  reference.appendChild(properties)
  reference.appendChild(OfficeXml.wElement(document, "commentReference", { id: String(id) }))
  const find = (name: string) =>
    parent === undefined
      ? undefined
      : OfficeXml.descendants(document, name).find((item) => OfficeXml.wAttr(item, "id") === String(parent))
  const parentStart = find("commentRangeStart")
  const parentEnd = find("commentRangeEnd")
  const parentReference = find("commentReference")
  if (parentStart && parentEnd && parentReference) {
    parentStart.parentNode?.insertBefore(start, parentStart.nextSibling)
    parentEnd.parentNode?.insertBefore(end, parentEnd)
    const run = parentReference.parentNode
    run?.parentNode?.insertBefore(reference, run.nextSibling)
    return
  }
  const first = runs[0]
  const last = runs[runs.length - 1]
  first.parentNode?.insertBefore(start, first)
  last.parentNode?.insertBefore(end, last.nextSibling)
  end.parentNode?.insertBefore(reference, end.nextSibling)
}

async function ensureParts(pkg: OfficePackage.Package) {
  const rels = OfficePackage.relsOf("word/document.xml")
  let relations = await pkg.text(rels)
  let types = await pkg.text("[Content_Types].xml")
  const known = OfficePackage.relationships(relations)
  let next = known.reduce((max, item) => Math.max(max, Number(item.id.replace(/^rId/, "")) || 0), 0)
  const parsed = {} as Record<(typeof PARTS)[number]["part"], OfficeXml.Document>
  for (const item of PARTS) {
    if (!pkg.has(item.part)) pkg.put(item.part, skeleton(item.root))
    parsed[item.part] = OfficeXml.parse(await pkg.text(item.part))
    const target = item.part.replace(/^word\//, "")
    if (!known.some((rel) => OfficePackage.resolve("word/document.xml", rel.target) === item.part))
      relations = relations.replace(
        "</Relationships>",
        `<Relationship Id="rId${++next}" Type="${item.rel}" Target="${target}"/></Relationships>`,
      )
    if (!types.includes(`PartName="/${item.part}"`))
      types = types.replace("</Types>", `<Override PartName="/${item.part}" ContentType="${item.type}"/></Types>`)
  }
  pkg.put(rels, relations)
  pkg.put("[Content_Types].xml", types)
  return parsed
}

function skeleton(root: string): string {
  const declarations = Object.entries(NS)
    .map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`)
    .join(" ")
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${root} ${declarations} mc:Ignorable="w14 w15 w16cid w16cex"></${root}>`
}

function element(document: OfficeXml.Document, namespace: string, name: string, attributes: Record<string, string> = {}) {
  const created = document.createElementNS(namespace, name)
  for (const [key, value] of Object.entries(attributes)) {
    const prefix = key.split(":")[0] as keyof typeof NS | "xml"
    if (prefix === "xml") created.setAttribute(key, value)
    else created.setAttributeNS(NS[prefix], key, value)
  }
  return created
}

function style(document: OfficeXml.Document, value: string) {
  const properties = element(document, NS.w, "w:rPr")
  properties.appendChild(element(document, NS.w, "w:rStyle", { "w:val": value }))
  return properties
}

function paragraphId(comment: Element): string | undefined {
  for (const paragraph of OfficeXml.descendants(comment, "p")) {
    const value = paragraph.getAttributeNS(NS.w14, "paraId") ?? paragraph.getAttribute("w14:paraId")
    if (value) return value
  }
  return undefined
}

function initials(author: string): string {
  return author
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase())
    .join("")
    .slice(0, 3)
}

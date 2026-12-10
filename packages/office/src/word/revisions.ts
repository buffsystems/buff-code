export * as WordRevisions from "./revisions.js"

import { OfficeXml } from "../xml.js"
import { OfficeRuns } from "../runs.js"

/**
 * Отслеживаемые правки: принять или отклонить все (или только одного автора). Удалённый знак
 * абзаца при принятии склеивает абзац со следующим — как это делает Word.
 */

type Element = OfficeXml.Element

const CHANGES = ["rPrChange", "pPrChange", "sectPrChange", "tblPrChange", "tblGridChange", "tcPrChange", "trPrChange", "tblPrExChange", "numberingChange"]

const by = (author: string | undefined) => (element: Element) =>
  author === undefined || OfficeXml.wAttr(element, "author") === author

export function accept(root: OfficeXml.Node, author?: string): void {
  const mine = by(author)
  for (const mark of OfficeXml.descendants(root, "del").filter((item) => isParagraphMark(item) && mine(item)))
    joinWithNext(mark)
  for (const mark of OfficeXml.descendants(root, "ins").filter((item) => isParagraphMark(item) && mine(item)))
    OfficeXml.remove(mark)
  for (const name of ["del", "moveFrom"])
    for (const item of OfficeXml.descendants(root, name).filter(mine)) OfficeXml.remove(item)
  for (const name of ["ins", "moveTo"]) for (const item of OfficeXml.descendants(root, name).filter(mine)) OfficeXml.unwrap(item)
  for (const name of CHANGES) for (const item of OfficeXml.descendants(root, name).filter(mine)) OfficeXml.remove(item)
  for (const name of ["moveFromRangeStart", "moveFromRangeEnd", "moveToRangeStart", "moveToRangeEnd"])
    for (const item of OfficeXml.descendants(root, name)) OfficeXml.remove(item)
}

export function reject(root: OfficeXml.Node, author?: string): void {
  const mine = by(author)
  for (const mark of OfficeXml.descendants(root, "ins").filter((item) => isParagraphMark(item) && mine(item)))
    joinWithNext(mark)
  for (const mark of OfficeXml.descendants(root, "del").filter((item) => isParagraphMark(item) && mine(item)))
    OfficeXml.remove(mark)
  for (const name of ["ins", "moveTo"])
    for (const item of OfficeXml.descendants(root, name).filter(mine)) OfficeXml.remove(item)
  for (const name of ["del", "moveFrom"])
    for (const item of OfficeXml.descendants(root, name).filter(mine)) {
      for (const text of OfficeXml.descendants(item, "delText")) renameToText(text)
      OfficeXml.unwrap(item)
    }
  for (const name of CHANGES)
    for (const item of OfficeXml.descendants(root, name).filter(mine)) {
      const previous = OfficeXml.children(item)[0]
      const owner = item.parentNode
      if (previous && owner && OfficeXml.isElement(owner)) {
        while (owner.firstChild) owner.removeChild(owner.firstChild)
        while (previous.firstChild) owner.appendChild(previous.firstChild)
      } else OfficeXml.remove(item)
    }
}

/** Метка правки в свойствах знака абзаца (`w:pPr/w:rPr/w:del|w:ins`). */
function isParagraphMark(element: Element): boolean {
  const properties = element.parentNode
  return OfficeXml.isElement(properties) && properties.localName === "rPr" && OfficeXml.isElement(properties.parentNode) && properties.parentNode.localName === "pPr"
}

/** Знак абзаца убран: содержимое абзаца переходит в начало следующего. */
function joinWithNext(mark: Element): void {
  const paragraph = OfficeXml.ancestor(mark, "p")
  OfficeXml.remove(mark)
  if (!paragraph) return
  const next = OfficeRuns.nextElement(paragraph)
  if (!next || next.localName !== "p") return
  const anchor = OfficeXml.child(next, "pPr")?.nextSibling ?? next.firstChild
  for (const item of OfficeXml.children(paragraph).filter((child) => child.localName !== "pPr"))
    next.insertBefore(item, anchor ?? null)
  OfficeXml.remove(paragraph)
}

function renameToText(element: Element): void {
  const owner = element.ownerDocument
  if (!owner) return
  const text = OfficeXml.wElement(owner, "t")
  OfficeRuns.setText(text, element.textContent ?? "")
  if (element.getAttribute("xml:space") === "preserve") text.setAttribute("xml:space", "preserve")
  element.parentNode?.replaceChild(text, element)
}

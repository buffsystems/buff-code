export * as OfficeXml from "./xml.js"

import { DOMParser, XMLSerializer, type Document, type Element, type Node } from "@xmldom/xmldom"

/** Разбор и запись частей XML как DOM: правка дерева не портит то, чего не касается. */

export { DOMParser, XMLSerializer }
export type { Document, Element, Node }

export const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

export function parse(xml: string): Document {
  return new DOMParser().parseFromString(xml, "text/xml")
}

export function serialize(document: Document): string {
  const text = new XMLSerializer().serializeToString(document)
  return text.startsWith("<?xml") ? text : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${text}`
}

export function isElement(node: Node | null | undefined): node is Element {
  return node?.nodeType === 1
}

/** Дочерние элементы (с локальным именем, если дано). */
export function children(parent: Node, name?: string): Element[] {
  const found: Element[] = []
  for (let node = parent.firstChild; node; node = node.nextSibling)
    if (isElement(node) && (name === undefined || node.localName === name)) found.push(node)
  return found
}

export function child(parent: Node, name: string): Element | undefined {
  return children(parent, name)[0]
}

/** Все потомки с локальным именем, в порядке документа. */
export function descendants(parent: Node, name: string): Element[] {
  const found: Element[] = []
  const walk = (node: Node) => {
    for (let item = node.firstChild; item; item = item.nextSibling)
      if (isElement(item)) {
        if (item.localName === name) found.push(item)
        walk(item)
      }
  }
  walk(parent)
  return found
}

/** Ближайший предок с локальным именем. */
export function ancestor(node: Node, name: string): Element | undefined {
  for (let item = node.parentNode; item; item = item.parentNode) if (isElement(item) && item.localName === name) return item
  return undefined
}

/** Атрибут `w:<name>` (или без префикса). */
export function wAttr(element: Element, name: string): string | undefined {
  return element.getAttributeNS(W, name) ?? element.getAttribute(`w:${name}`) ?? undefined
}

/** Новый элемент `w:<name>` с атрибутами `w:*`. */
export function wElement(document: Document, name: string, attributes: Record<string, string> = {}): Element {
  const element = document.createElementNS(W, `w:${name}`)
  for (const [key, value] of Object.entries(attributes)) element.setAttributeNS(W, `w:${key}`, value)
  return element
}

export function remove(node: Node): void {
  node.parentNode?.removeChild(node)
}

/** Заменить элемент его детьми. */
export function unwrap(element: Element): void {
  const parent = element.parentNode
  if (!parent) return
  while (element.firstChild) parent.insertBefore(element.firstChild, element)
  parent.removeChild(element)
}

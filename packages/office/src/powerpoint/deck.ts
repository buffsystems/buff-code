export * as PowerPointDeck from "./deck.js"

import path from "node:path"
import { OfficePackage } from "../package.js"
import { OfficeRuns } from "../runs.js"
import { OfficeSweep } from "../sweep.js"
import { PowerPointParts } from "./parts.js"
import { OfficeXml } from "../xml.js"

/**
 * Презентация, открытая для правки: порядок слайдов, копия слайда со всей служебной записью,
 * удаление с уборкой осиротевших частей, замена текста, цвета и шрифты темы. Слайд — DOM его
 * части; остальное в файле не трогается.
 */

type Element = OfficeXml.Element

const PRESENTATION = "ppt/presentation.xml"
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const P = "http://schemas.openxmlformats.org/presentationml/2006/main"
const SLIDE_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"
const SLOTS = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]

export interface Slide {
  readonly index: number
  readonly part: string
  readonly layout?: string
  readonly title?: string
}

export interface Theme {
  readonly name: string
  readonly colors?: Record<string, string>
  readonly headFontFace?: string
  readonly bodyFontFace?: string
}

export interface Editor {
  readonly pkg: OfficePackage.Package
  readonly slides: () => Promise<Slide[]>
  /** DOM слайда с этим номером (с 1); правки в нём записываются при сохранении. */
  readonly slide: (index: number) => Promise<OfficeXml.Document>
  readonly duplicate: (index: number, options?: { after?: number }) => Promise<number>
  readonly remove: (index: number) => Promise<void>
  readonly move: (from: number, to: number) => Promise<void>
  readonly replaceText: (find: string, replacement: string, options?: { slide?: number }) => Promise<number>
  readonly applyTheme: (theme: Theme) => Promise<void>
  readonly save: (target?: string) => Promise<string>
}

export async function open(file: string): Promise<Editor> {
  const pkg = await OfficePackage.open(file)
  const opened = new Map<string, OfficeXml.Document>()
  const dom = async (part: string) => {
    const known = opened.get(part)
    if (known) return known
    const parsed = OfficeXml.parse(await pkg.text(part))
    opened.set(part, parsed)
    return parsed
  }
  // Удалённые слайды оставляют части без ссылок — их убирают при сохранении, и только тогда.
  let removed = false
  const presentation = () => dom(PRESENTATION)
  const presentationRels = () => dom(OfficePackage.relsOf(PRESENTATION))

  /** Записи `p:sldId` по порядку и части слайдов, на которые они указывают. */
  const order = async () => {
    const lists = OfficeXml.descendants(await presentation(), "sldIdLst").filter((item) => item.namespaceURI === P)
    const list = lists.length ? OfficeXml.children(lists[0], "sldId") : []
    const rels = OfficeXml.descendants(await presentationRels(), "Relationship")
    return list.map((entry) => {
      const id = entry.getAttributeNS(R, "id") ?? entry.getAttribute("r:id") ?? ""
      const rel = rels.find((item) => item.getAttribute("Id") === id)
      return { entry, rid: id, part: OfficePackage.resolve(PRESENTATION, rel?.getAttribute("Target") ?? "") }
    })
  }
  /** Запись слайда в списке разделов (`p14:sectionLst`), если разделы есть. */
  const sectionEntry = async (entry: Element) =>
    OfficeXml.descendants(await presentation(), "sldId").find(
      (item) => item.namespaceURI !== P && item.getAttribute("id") === entry.getAttribute("id"),
    )
  const at = async (index: number) => {
    const list = await order()
    const found = list[index - 1]
    if (!found) throw new Error(`There is no slide ${index}; the deck has ${list.length}.`)
    return found
  }

  const editor: Editor = {
    pkg,
    slides: async () => {
      const list = await order()
      const out: Slide[] = []
      for (const [i, item] of list.entries()) {
        const layout = await PowerPointParts.layoutName(pkg, item.part)
        const title = titleOf(await dom(item.part))
        out.push({ index: i + 1, part: item.part, ...(layout ? { layout } : {}), ...(title ? { title } : {}) })
      }
      return out
    },
    slide: async (index) => dom((await at(index)).part),
    duplicate: async (index, options = {}) => {
      const source = await at(index)
      const list = await order()
      const part = PowerPointParts.freeName(pkg, "ppt/slides/slide", ".xml")
      pkg.put(part, OfficeXml.serialize(await dom(source.part)))
      const sourceRels = OfficePackage.relsOf(source.part)
      if (pkg.has(sourceRels)) {
        let rels = await pkg.text(sourceRels)
        rels = await PowerPointParts.copyOwned(pkg, rels, source.part, part)
        pkg.put(OfficePackage.relsOf(part), rels)
      }
      await PowerPointParts.addType(pkg, part, SLIDE_TYPE)
      const relsDocument = await presentationRels()
      const rid = PowerPointParts.nextRid(relsDocument)
      const rel = relsDocument.createElementNS(relsDocument.documentElement?.namespaceURI ?? null, "Relationship")
      rel.setAttribute("Id", rid)
      rel.setAttribute("Type", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide")
      rel.setAttribute("Target", path.posix.relative("ppt", part))
      relsDocument.documentElement?.appendChild(rel)
      const ids = list.map((item) => Number(item.entry.getAttribute("id")) || 255)
      const entry = source.entry.cloneNode(false) as Element
      entry.setAttribute("id", String(Math.max(255, ...ids) + 1))
      entry.setAttributeNS(R, "r:id", rid)
      const after = list[(options.after ?? index) - 1]?.entry ?? source.entry
      after.parentNode?.insertBefore(entry, after.nextSibling)
      const section = await sectionEntry(after)
      if (section) {
        const copy = section.cloneNode(false) as Element
        copy.setAttribute("id", entry.getAttribute("id") ?? "")
        section.parentNode?.insertBefore(copy, section.nextSibling)
      }
      return list.indexOf(list.find((item) => item.entry === after)!) + 2
    },
    remove: async (index) => {
      const target = await at(index)
      const section = await sectionEntry(target.entry)
      if (section) OfficeXml.remove(section)
      OfficeXml.remove(target.entry)
      const rel = OfficeXml.descendants(await presentationRels(), "Relationship").find((item) => item.getAttribute("Id") === target.rid)
      if (rel) OfficeXml.remove(rel)
      removed = true
    },
    move: async (from, to) => {
      const list = await order()
      const moving = (await at(from)).entry
      const anchor = list[to - 1]?.entry
      if (!anchor) throw new Error(`There is no position ${to}; the deck has ${list.length} slides.`)
      const place = (item: Element, near: Element) =>
        to > from ? near.parentNode?.insertBefore(item, near.nextSibling) : near.parentNode?.insertBefore(item, near)
      // Слайд переходит и в раздел того слайда, рядом с которым встаёт.
      const [movingSection, anchorSection] = [await sectionEntry(moving), await sectionEntry(anchor)]
      if (movingSection && anchorSection) place(movingSection, anchorSection)
      place(moving, anchor)
    },
    replaceText: async (find, replacement, options = {}) => {
      if (!find) throw new Error("Nothing to find: the search text is empty.")
      const list = await order()
      const chosen = options.slide ? [await at(options.slide)] : list
      let count = 0
      for (const item of chosen) {
        const slide = await dom(item.part)
        OfficeRuns.merge(slide)
        for (const paragraph of OfficeXml.descendants(slide, "p").filter((p) => p.namespaceURI?.includes("drawingml"))) {
          for (let from = 0; ; ) {
            const at = OfficeRuns.segments(paragraph).text.indexOf(find, from)
            if (at < 0) break
            const runs = OfficeRuns.isolate(paragraph, at, at + find.length)
            if (!runs) {
              from = at + find.length
              continue
            }
            OfficeRuns.replaceRuns(runs, replacement)
            from = at + replacement.length
            count++
          }
        }
      }
      if (!count) throw new Error(`"${find}" was not found in ${options.slide ? `slide ${options.slide}` : "the slides"}.`)
      return count
    },
    applyTheme: async (theme) => {
      if (!theme.name) throw new Error("The theme needs a name.")
      const master = (await order()).length ? await PowerPointParts.themePart(pkg) : "ppt/theme/theme1.xml"
      const document = await dom(master)
      const scheme = OfficeXml.descendants(document, "clrScheme")[0]
      if (theme.colors) {
        if (!scheme) throw new Error(`${master} has no colour scheme to change.`)
        for (const slot of Object.keys(theme.colors)) {
          if (!SLOTS.includes(slot)) throw new Error(`Unknown theme colour "${slot}"; slots: ${SLOTS.join(" ")}.`)
          const value = theme.colors[slot]
          if (!/^[0-9A-Fa-f]{6}$/.test(value)) throw new Error(`Theme colour ${slot} must be six hex digits without "#", not ${JSON.stringify(value)}.`)
          const holder = OfficeXml.children(scheme, slot)[0]
          if (!holder) continue
          while (holder.firstChild) holder.removeChild(holder.firstChild)
          const color = document.createElementNS(holder.namespaceURI, "a:srgbClr")
          color.setAttribute("val", value.toUpperCase())
          holder.appendChild(color)
        }
        scheme.setAttribute("name", theme.name)
      }
      for (const [name, face] of [["majorFont", theme.headFontFace], ["minorFont", theme.bodyFontFace]] as const) {
        const latin = OfficeXml.descendants(document, name).flatMap((font) => OfficeXml.children(font, "latin"))[0]
        if (face && latin) latin.setAttribute("typeface", face)
      }
      document.documentElement?.setAttribute("name", theme.name)
    },
    save: async (target) => {
      for (const [part, document] of opened) pkg.put(part, OfficeXml.serialize(document))
      if (removed) await OfficeSweep.sweep(pkg)
      return pkg.save(target)
    },
  }
  return editor
}

/** Заголовок слайда — текст заполнителя `title`/`ctrTitle`. */
export function titleOf(slide: OfficeXml.Document): string | undefined {
  for (const shape of OfficeXml.descendants(slide, "sp")) {
    const placeholder = OfficeXml.descendants(shape, "ph")[0]
    const type = placeholder?.getAttribute("type")
    if (type !== "title" && type !== "ctrTitle") continue
    const text = OfficeXml.descendants(shape, "t")
      .map((item) => item.textContent ?? "")
      .join("")
      .trim()
    if (text) return text
  }
  return undefined
}

export * as PowerPointParts from "./parts.js"

import path from "node:path"
import { OfficePackage } from "../package.js"
import { OfficeXml } from "../xml.js"

/** Служебная запись частей презентации: имена, связи, типы содержимого, тема, макет слайда. */

const NOTES_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"
const PRESENTATION = "ppt/presentation.xml"

/** Свободное имя части: `ppt/slides/slide7.xml`. */
export function freeName(pkg: OfficePackage.Package, prefix: string, suffix: string): string {
  for (let n = 1; ; n++) if (!pkg.has(`${prefix}${n}${suffix}`)) return `${prefix}${n}${suffix}`
}

export function nextRid(rels: OfficeXml.Document): string {
  const used = OfficeXml.descendants(rels, "Relationship").map((item) => Number((item.getAttribute("Id") ?? "").replace(/^rId/, "")) || 0)
  return `rId${Math.max(0, ...used) + 1}`
}

export async function addType(pkg: OfficePackage.Package, part: string, type: string) {
  const types = await pkg.text("[Content_Types].xml")
  if (types.includes(`PartName="/${part}"`)) return
  pkg.put("[Content_Types].xml", types.replace("</Types>", `<Override PartName="/${part}" ContentType="${type}"/></Types>`))
}

/**
 * Связи копии слайда: заметки и теги — личные части слайда, у копии свои (общие PowerPoint
 * считает поломкой); макет, картинки и диаграммы остаются общими.
 */
export async function copyOwned(pkg: OfficePackage.Package, rels: string, from: string, to: string): Promise<string> {
  let out = rels
  for (const rel of OfficePackage.relationships(rels)) {
    if (rel.external || (rel.type !== "notesSlide" && rel.type !== "tags")) continue
    const source = OfficePackage.resolve(from, rel.target)
    if (!pkg.has(source)) continue
    const copy = freeName(pkg, source.replace(/\d*\.xml$/, ""), ".xml")
    pkg.put(copy, await pkg.text(source))
    const sourceRels = OfficePackage.relsOf(source)
    if (pkg.has(sourceRels)) {
      const own = (await pkg.text(sourceRels)).replace(/Target="([^"]+)"/g, (whole, target: string) =>
        OfficePackage.resolve(source, target) === from ? `Target="${path.posix.relative(path.posix.dirname(copy), to)}"` : whole,
      )
      pkg.put(OfficePackage.relsOf(copy), own)
    }
    const types = await pkg.text("[Content_Types].xml")
    const type = types.match(new RegExp(`PartName="/${source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" ContentType="([^"]+)"`))?.[1]
    await addType(pkg, copy, type ?? (rel.type === "notesSlide" ? NOTES_TYPE : "application/vnd.openxmlformats-officedocument.presentationml.tags+xml"))
    out = out.replace(`Target="${rel.target}"`, `Target="${path.posix.relative(path.posix.dirname(to), copy)}"`)
  }
  return out
}

export async function layoutName(pkg: OfficePackage.Package, slide: string): Promise<string | undefined> {
  const rels = OfficePackage.relsOf(slide)
  if (!pkg.has(rels)) return undefined
  const layout = OfficePackage.relationships(await pkg.text(rels)).find((rel) => rel.type === "slideLayout")
  if (!layout) return undefined
  const part = OfficePackage.resolve(slide, layout.target)
  if (!pkg.has(part)) return undefined
  return (await pkg.text(part)).match(/<p:cSld\b[^>]*\bname="([^"]*)"/)?.[1]
}

export async function themePart(pkg: OfficePackage.Package): Promise<string> {
  const rels = OfficePackage.relationships(await pkg.text(OfficePackage.relsOf(PRESENTATION)))
  const master = rels.find((rel) => rel.type === "slideMaster")
  if (!master) return "ppt/theme/theme1.xml"
  const masterPart = OfficePackage.resolve(PRESENTATION, master.target)
  const theme = OfficePackage.relationships(await pkg.text(OfficePackage.relsOf(masterPart))).find((rel) => rel.type === "theme")
  return theme ? OfficePackage.resolve(masterPart, theme.target) : "ppt/theme/theme1.xml"
}

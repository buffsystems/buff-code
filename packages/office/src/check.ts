export * as OfficeCheck from "./check.js"

import { OfficePackage } from "./package.js"

/**
 * Проверка пакета Office, общая для всех приложений: каждая часть XML разбирается, у каждой части
 * есть тип содержимого, каждая внутренняя связь ведёт к существующей части. Именно эти поломки
 * заставляют Word, Excel и PowerPoint предлагать «восстановить» файл.
 */
export async function problems(pkg: OfficePackage.Package): Promise<string[]> {
  const found: string[] = []
  const parts = pkg.parts()
  for (const part of parts.filter((item) => /\.(xml|rels)$/i.test(item))) {
    const xml = await pkg.text(part)
    const error = OfficePackage.wellFormed(xml)
    if (error) found.push(`${part}: malformed XML (${error})`)
    found.push(...drawingProblems(part, xml))
  }
  if (!pkg.has("[Content_Types].xml")) return [...found, "[Content_Types].xml is missing"]
  const types = await pkg.text("[Content_Types].xml")
  const defaults = new Set(
    [...types.matchAll(/<Default\b[^>]*>/g)].map((match) => (OfficePackage.attribute(match[0], "Extension") ?? "").toLowerCase()),
  )
  const overrides = [...types.matchAll(/<Override\b[^>]*>/g)].map((match) =>
    OfficePackage.normalize(OfficePackage.attribute(match[0], "PartName") ?? ""),
  )
  // Запись Override без части не мешает приложениям (pptxgenjs пишет такие для каждого слайда).
  for (const part of parts) {
    if (part === "[Content_Types].xml") continue
    const extension = part.split(".").pop()?.toLowerCase() ?? ""
    if (!defaults.has(extension) && !overrides.includes(part)) found.push(`${part} has no content type`)
  }
  for (const rels of parts.filter((item) => item.endsWith(".rels"))) {
    const source = rels.replace(/_rels\/([^/]+)\.rels$/, "$1").replace(/^_rels\/\.rels$/, "")
    for (const rel of OfficePackage.relationships(await pkg.text(rels))) {
      if (rel.external || rel.target === "NULL") continue
      const target = OfficePackage.resolve(source || "/", rel.target)
      if (!pkg.has(target)) found.push(`${rels}: ${rel.id} points to ${target}, which is not in the file`)
    }
  }
  return found
}

/** Значения DrawingML, которые приложения не принимают: цвет не из шести шестнадцатеричных цифр, отрицательная тень. */
export function drawingProblems(part: string, xml: string): string[] {
  const found: string[] = []
  const colors = new Set([...xml.matchAll(/<a:srgbClr\b[^>]*\bval="([^"]*)"/g)].map((match) => match[1]))
  for (const color of colors)
    if (!/^[0-9A-Fa-f]{6}$/.test(color))
      found.push(`${part}: colour "${color}" must be six hex digits with no "#" (a theme colour name belongs in <a:schemeClr>)`)
  for (const match of xml.matchAll(/<a:(outerShdw|innerShdw)\b[^>]*>/g))
    for (const name of ["dist", "blurRad"]) {
      const value = Number(OfficePackage.attribute(match[0], name) ?? 0)
      if (value < 0) found.push(`${part}: a ${match[1]} has ${name}="${value}"; it must not be negative`)
    }
  return found
}

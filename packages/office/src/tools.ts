export * as OfficeTools from "./tools.js"

import { existsSync } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { OfficeLibreOffice } from "./libreoffice.js"
import { OfficePackage } from "./package.js"
import type { OfficeServer } from "./server.js"

/** Общее для инструментов всех трёх приложений. */

/** Строгая схема входа: все поля обязательны, лишних нет (необязательное — через `null`). */
export function schema(properties: { [key: string]: OfficeServer.Json }): OfficeServer.Schema {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false }
}

/** Путь к существующему файлу — относительно папки, где работает агент. */
export function file(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("path is required")
  const resolved = path.resolve(value)
  if (!existsSync(resolved)) throw new Error(`File not found: ${resolved}`)
  return resolved
}

export function optional(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}

/** Что получает код модели помимо библиотек приложения: части архива и файлы. */
export function helpers(pkg: typeof OfficePackage) {
  return {
    open: pkg.open,
    relationships: pkg.relationships,
    relsOf: pkg.relsOf,
    resolve: pkg.resolve,
    attribute: pkg.attribute,
    escape: pkg.escape,
    unescape: pkg.unescape,
    wellFormed: pkg.wellFormed,
    fs,
    path,
  }
}

/** Картинки страниц через LibreOffice, если он есть; иначе — что именно недоступно. */
export async function preview(target: string, pages: unknown): Promise<OfficeServer.Result> {
  const wanted = Array.isArray(pages) ? pages.filter((page): page is number => Number.isInteger(page)) : undefined
  const result = await OfficeLibreOffice.preview(target, wanted)
  if (result.kind === "images")
    return { text: `${result.images.length} page image(s) of ${path.basename(target)}.`, images: result.images }
  if (result.kind === "pdf")
    return { text: `Poppler (pdftoppm) is not installed, so no page images. LibreOffice made a PDF: ${result.pdf}` }
  return {
    text: "LibreOffice is not installed on this machine, so no page images can be made. The check tool still verifies the file's structure; layout has to be judged from the read output (positions, sizes, text).",
  }
}

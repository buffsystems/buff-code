export * as OfficePackage from "./package.js"

import { rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { XMLValidator } from "fast-xml-parser"
import JSZip from "jszip"

/**
 * Файл Office (.docx, .xlsx, .pptx) — ZIP-архив частей XML. Здесь он открыт как набор частей:
 * прочитать, заменить, удалить, сохранить. Правка на уровне частей не трогает то, чего не
 * касается, — поэтому ею правят файлы, где библиотека пересобрала бы и потеряла лишнее.
 */
export interface Package {
  readonly file: string
  readonly parts: () => string[]
  readonly has: (part: string) => boolean
  readonly text: (part: string) => Promise<string>
  readonly bytes: (part: string) => Promise<Uint8Array>
  readonly put: (part: string, content: string | Uint8Array) => void
  readonly remove: (part: string) => void
  /** Записать архив — по умолчанию поверх исходного файла; запись атомарная. */
  readonly save: (target?: string) => Promise<string>
}

export async function open(file: string): Promise<Package> {
  const zip = await JSZip.loadAsync(await Bun.file(file).arrayBuffer()).catch(() => {
    throw new Error(
      `${file} is not an Office Open XML file (.docx, .xlsx, .pptx and their templates). Older binary formats (.doc, .xls, .ppt) are not supported.`,
    )
  })
  const entry = (part: string) => {
    const found = zip.file(normalize(part))
    if (!found) throw new Error(`No part ${part} in ${path.basename(file)}`)
    return found
  }
  return {
    file,
    parts: () =>
      Object.values(zip.files)
        .filter((item) => !item.dir)
        .map((item) => item.name),
    has: (part) => zip.file(normalize(part)) !== null,
    text: (part) => entry(part).async("string"),
    bytes: (part) => entry(part).async("uint8array"),
    put: (part, content) => void zip.file(normalize(part), content, { createFolders: false }),
    remove: (part) => void zip.remove(normalize(part)),
    save: async (target = file) => {
      // Записи-папки в архиве Office не нужны, а Word через облачное совместное редактирование
      // отказывался открывать файл с ними.
      // (`zip.remove` у папки удалил бы и её содержимое — убираем только саму запись.)
      for (const item of Object.values(zip.files)) if (item.dir) delete zip.files[item.name]
      const data = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
      await writeAtomic(target, data)
      return target
    },
  }
}

/** Части в архиве лежат без ведущей косой черты, а ссылки на них её часто имеют. */
export function normalize(part: string): string {
  return part.replace(/^\/+/, "")
}

/** Путь части, на которую ссылается связь из `from` (цель связи — относительно папки источника). */
export function resolve(from: string, target: string): string {
  if (target.startsWith("/")) return normalize(target)
  return path.posix.normalize(path.posix.join(path.posix.dirname(normalize(from)), target))
}

/** Файл связей части: `xl/workbook.xml` → `xl/_rels/workbook.xml.rels`. */
export function relsOf(part: string): string {
  const name = normalize(part)
  return path.posix.join(path.posix.dirname(name), "_rels", `${path.posix.basename(name)}.rels`)
}

export interface Relationship {
  readonly id: string
  readonly type: string
  readonly target: string
  readonly external: boolean
}

/** Связи из XML файла `.rels`; тип — последний сегмент URI (`worksheet`, `image`, …). */
export function relationships(xml: string): Relationship[] {
  return [...xml.matchAll(/<Relationship\b[^>]*>/g)].map((match) => {
    const tag = match[0]
    return {
      id: attribute(tag, "Id") ?? "",
      type: (attribute(tag, "Type") ?? "").split("/").pop() ?? "",
      target: attribute(tag, "Target") ?? "",
      external: attribute(tag, "TargetMode") === "External",
    }
  })
}

/** Значение атрибута в открывающем теге (с учётом префикса пространства имён, если он дан). */
export function attribute(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`\\s${name.replace(":", "\\:")}="([^"]*)"`))
  return match ? unescape(match[1]) : undefined
}

export function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

export function unescape(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&")
}

/** XML разбирается без ошибок — иначе текст ошибки. */
export function wellFormed(xml: string): string | undefined {
  const result = XMLValidator.validate(xml)
  if (result !== true) return `line ${result.err.line}: ${result.err.msg}`
  // Разборщик пропускает голый `&` (в атрибутах тоже); для Office это испорченный файл.
  const text = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g, (block) => block.replace(/&/g, " "))
  const bare = text.match(/&(?!(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z_][\w.-]*);)/)
  if (bare?.index === undefined) return undefined
  const line = text.slice(0, bare.index).split("\n").length
  return `line ${line}: "&" must be written &amp; (near "${text.slice(Math.max(0, bare.index - 20), bare.index + 20)}")`
}

async function writeAtomic(target: string, data: Uint8Array) {
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.tmp`)
  await writeFile(temporary, data)
  await rename(temporary, target)
}

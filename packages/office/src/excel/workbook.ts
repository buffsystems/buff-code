export * as ExcelWorkbook from "./workbook.js"

import { OfficePackage } from "../package.js"
import { ExcelAddress } from "./address.js"

/**
 * Книга Excel, прочитанная прямо из частей XML: листы, ячейки с формулами и сохранёнными
 * значениями, форматы чисел. Читаем сами, а не библиотекой, — чтобы видеть файл как есть и
 * потом вписать пересчитанные значения, не пересобирая остального.
 */

export type Value = number | string | boolean | { readonly error: string } | null

export interface Cell {
  readonly address: string
  readonly row: number
  readonly column: number
  /** Сохранённое значение (для формулы — результат последнего пересчёта, если он был). */
  readonly value: Value
  /** Текст формулы без `=`; у общих формул уже сдвинут под эту ячейку. */
  readonly formula?: string
  /** Формула массива или динамическая — значение растекается из этой ячейки. */
  readonly array?: boolean
  /** Диапазон, который занимает формула массива (`B2:B6`). */
  readonly arrayRef?: string
  /** Динамический массив Excel 365 (у ячейки есть метаданные `cm`), а не старая формула массива. */
  readonly dynamic?: boolean
  readonly style: number
}

export interface Sheet {
  readonly name: string
  readonly part: string
  readonly state: "visible" | "hidden" | "veryHidden"
  readonly cells: Map<string, Cell>
  readonly merges: string[]
  readonly bounds: ExcelAddress.Cell
  readonly tables: Table[]
}

/** Таблица Excel (Вставка → Таблица): на неё ссылаются формулы вида `Sales[Amount]`. */
export interface Table {
  readonly name: string
  readonly ref: string
  readonly headerRows: number
  readonly totalsRows: number
  readonly columns: string[]
}

export interface Workbook {
  readonly sheets: Sheet[]
  /** Определённые имена; `scope` — номер листа для имени, видного только на нём. */
  readonly names: { readonly name: string; readonly ref: string; readonly scope?: number }[]
  /** Номер стиля ячейки → формат числа (код), чтобы показать даты датами. */
  readonly formats: string[]
  readonly parts: string[]
}

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])

export async function load(pkg: OfficePackage.Package): Promise<Workbook> {
  const book = await pkg.text("xl/workbook.xml")
  const rels = OfficePackage.relationships(await pkg.text(OfficePackage.relsOf("xl/workbook.xml")))
  const strings = pkg.has("xl/sharedStrings.xml") ? sharedStrings(await pkg.text("xl/sharedStrings.xml")) : []
  const formats = pkg.has("xl/styles.xml") ? styleFormats(await pkg.text("xl/styles.xml")) : []
  const sheets: Sheet[] = []
  for (const tag of book.match(/<sheet\b[^>]*>/g) ?? []) {
    const id = OfficePackage.attribute(tag, "r:id")
    const target = rels.find((rel) => rel.id === id)
    if (!target || target.type !== "worksheet") continue
    const part = OfficePackage.resolve("xl/workbook.xml", target.target)
    const state = (OfficePackage.attribute(tag, "state") ?? "visible") as Sheet["state"]
    const loaded = sheet(OfficePackage.attribute(tag, "name") ?? part, part, state, await pkg.text(part), strings)
    sheets.push({ ...loaded, tables: await tables(pkg, part) })
  }
  const names = [...book.matchAll(/<definedName\b([^>]*)>([^<]*)<\/definedName>/g)].map((match) => {
    const scope = OfficePackage.attribute(match[0], "localSheetId")
    return {
      name: OfficePackage.attribute(match[0], "name") ?? "",
      ref: OfficePackage.unescape(match[2]),
      ...(scope === undefined ? {} : { scope: Number(scope) }),
    }
  })
  return { sheets, names, formats, parts: pkg.parts() }
}

async function tables(pkg: OfficePackage.Package, part: string): Promise<Table[]> {
  const rels = OfficePackage.relsOf(part)
  if (!pkg.has(rels)) return []
  const found: Table[] = []
  for (const rel of OfficePackage.relationships(await pkg.text(rels))) {
    const target = OfficePackage.resolve(part, rel.target)
    if (rel.type !== "table" || !pkg.has(target)) continue
    const xml = await pkg.text(target)
    const head = xml.match(/<table\b[^>]*>/)?.[0] ?? ""
    found.push({
      name: OfficePackage.attribute(head, "displayName") ?? OfficePackage.attribute(head, "name") ?? "",
      ref: OfficePackage.attribute(head, "ref") ?? "",
      headerRows: Number(OfficePackage.attribute(head, "headerRowCount") ?? 1),
      totalsRows: Number(OfficePackage.attribute(head, "totalsRowCount") ?? 0),
      columns: [...xml.matchAll(/<tableColumn\b[^>]*>/g)].map((match) =>
        OfficePackage.unescape(OfficePackage.attribute(match[0], "name") ?? ""),
      ),
    })
  }
  return found
}

function sheet(name: string, part: string, state: Sheet["state"], xml: string, strings: string[]): Omit<Sheet, "tables"> {
  const cells = new Map<string, Cell>()
  const shared = new Map<string, { formula: string; row: number; column: number }>()
  let bounds: ExcelAddress.Cell = { row: 0, column: 0 }
  for (const match of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const head = `<c${match[1]}>`
    const address = OfficePackage.attribute(head, "r")
    if (!address) continue
    const at = ExcelAddress.parse(address)
    const body = match[2] ?? ""
    const type = OfficePackage.attribute(head, "t")
    const style = Number(OfficePackage.attribute(head, "s") ?? 0)
    const f = body.match(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/)
    let formula: string | undefined
    let array = false
    let arrayRef: string | undefined
    if (f) {
      const fhead = `<f${f[1]}>`
      const kind = OfficePackage.attribute(fhead, "t")
      const text = f[2] === undefined ? undefined : OfficePackage.unescape(f[2])
      const index = OfficePackage.attribute(fhead, "si")
      if (kind === "shared" && index !== undefined) {
        if (text) shared.set(index, { formula: text, row: at.row, column: at.column })
        const master = shared.get(index)
        formula = text || (master && ExcelAddress.shift(master.formula, at.row - master.row, at.column - master.column))
      } else formula = text
      array = kind === "array"
      if (array) arrayRef = OfficePackage.attribute(fhead, "ref") ?? address
    }
    const dynamic = array && OfficePackage.attribute(head, "cm") !== undefined
    const raw = body.match(/<v>([\s\S]*?)<\/v>/)?.[1]
    const value = cellValue(type, raw === undefined ? undefined : OfficePackage.unescape(raw), body, strings)
    if (value === null && formula === undefined) continue
    cells.set(address, { address, ...at, value, ...(formula ? { formula } : {}), ...(array ? { array, arrayRef, dynamic } : {}), style })
    bounds = { row: Math.max(bounds.row, at.row), column: Math.max(bounds.column, at.column) }
  }
  const merges = [...xml.matchAll(/<mergeCell\b[^>]*\bref="([^"]+)"/g)].map((match) => match[1])
  return { name, part, state, cells, merges, bounds }
}

function cellValue(type: string | undefined, raw: string | undefined, body: string, strings: string[]): Value {
  if (type === "inlineStr") return richText(body)
  if (raw === undefined) return null
  if (type === "s") return strings[Number(raw)] ?? ""
  if (type === "str") return raw
  if (type === "b") return raw === "1"
  if (type === "e") return { error: raw }
  const number = Number(raw)
  return Number.isFinite(number) ? number : raw
}

/** Текст из `<t>` всех прогонов (`<r>`) — так хранится и общая строка, и строка в ячейке. */
function richText(xml: string): string {
  return [...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((match) => OfficePackage.unescape(match[1])).join("")
}

function sharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) =>
    richText(match[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")),
  )
}

function styleFormats(xml: string): string[] {
  const custom = new Map(
    [...xml.matchAll(/<numFmt\b[^>]*>/g)].map((match) => [
      Number(OfficePackage.attribute(match[0], "numFmtId")),
      OfficePackage.attribute(match[0], "formatCode") ?? "",
    ]),
  )
  const xfs = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? ""
  return [...xfs.matchAll(/<xf\b[^>]*>/g)].map((match) => {
    const id = Number(OfficePackage.attribute(match[0], "numFmtId") ?? 0)
    return custom.get(id) ?? (BUILTIN_DATES.has(id) ? "yyyy-mm-dd" : "")
  })
}

/** Формат показывает дату или время (буквы d/m/y/h/s вне кавычек и скобок). */
export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")
  return /[dmyhs]/i.test(bare) && !/^general$/i.test(bare)
}

/** Серийное число Excel (система 1900) → ISO-дата/время. */
export function serialDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400000)
  const iso = new Date(ms).toISOString()
  return serial % 1 === 0 ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ")
}

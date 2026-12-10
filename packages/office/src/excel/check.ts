export * as ExcelCheck from "./check.js"

import { OfficePackage } from "../package.js"
import { ExcelAddress } from "./address.js"
import { ExcelCalc } from "./calc.js"
import { ExcelLint } from "./lint.js"
import { ExcelTables } from "./tables.js"
import { ExcelWorkbook } from "./workbook.js"

/**
 * Проверка книги: пересчитать все формулы, вписать значения в файл и назвать ошибки. Вписываются
 * только `<v>` ячеек с формулами — остальное в файле не пересобирается. Книга помечается «пересчитать
 * при открытии», чтобы Excel всё равно посчитал по-своему.
 */

export interface Report {
  readonly status: "success" | "errors_found" | "warnings_found"
  readonly engine: "built-in (IronCalc)"
  readonly total_formulas: number
  readonly total_errors: number
  readonly error_summary: Record<string, { count: number; locations: string[]; details?: Record<string, string> }>
  readonly not_computed: { cell: string; formula: string; reason: string }[]
  /** Формулы, которые здесь считаются, а в Excel дадут другое: нет `_xlfn.`, неявное пересечение. */
  readonly formula_warnings: { cell: string; formula: string; warning: string }[]
  readonly values_written: boolean
}

export async function check(file: string, write: boolean): Promise<Report> {
  const pkg = await OfficePackage.open(file)
  const book = await ExcelWorkbook.load(pkg)
  const results = ExcelCalc.calculate(book)
  const summary: Report["error_summary"] = {}
  const unsupported: Report["not_computed"] = []
  const warnings: Report["formula_warnings"] = []
  let formulas = 0
  let errors = 0
  const tables = book.sheets.flatMap((sheet) => sheet.tables.map((table) => ({ sheet: sheet.name, table })))
  const record = (where: string, outcome: ExcelCalc.Outcome) => {
    if (outcome.kind !== "error") return
    errors++
    const entry = (summary[outcome.error] ??= { count: 0, locations: [] })
    entry.count++
    entry.locations.push(where)
    if (outcome.detail) (entry.details ??= {})[where] = outcome.detail
  }
  for (const sheet of book.sheets) {
    for (const cell of sheet.cells.values()) {
      if (cell.formula === undefined) continue
      formulas++
      const where = `${quote(sheet.name)}!${cell.address}`
      for (const warning of ExcelLint.lint(seen(cell.formula, tables, sheet.name, cell), !cell.array))
        warnings.push({ cell: where, formula: `=${cell.formula}`, warning })
      const outcome = results.get(`${sheet.name}!${cell.address}`)
      if (!outcome) continue
      if (outcome.kind === "unsupported")
        unsupported.push({ cell: where, formula: `=${cell.formula}`, reason: outcome.reason })
      record(where, outcome)
    }
    // Ячейки, куда растекается формула массива: ошибка в них — тоже ошибка книги
    // (например, диапазон формулы больше её результата).
    for (const [name, outcome] of results) {
      if (!name.startsWith(`${sheet.name}!`)) continue
      const address = name.slice(sheet.name.length + 1)
      if (sheet.cells.get(address)?.formula !== undefined || outcome.kind !== "error") continue
      const detail = outcome.detail ?? "a cell in an array formula's range — is the range larger than the result?"
      record(`${quote(sheet.name)}!${address}`, { ...outcome, detail })
    }
  }
  if (write) {
    for (const sheet of book.sheets) {
      const xml = await pkg.text(sheet.part)
      const result = (address: string) => results.get(`${sheet.name}!${address}`)
      const missing = [...results.keys()]
        .filter((name) => name.startsWith(`${sheet.name}!`))
        .map((name) => name.slice(sheet.name.length + 1))
        .filter((address) => !sheet.cells.has(address))
      pkg.put(sheet.part, withCells(withValues(xml, result), missing, result))
    }
    pkg.put("xl/workbook.xml", recalcOnLoad(await pkg.text("xl/workbook.xml")))
    await pkg.save()
  }
  return {
    status: errors ? "errors_found" : warnings.length ? "warnings_found" : "success",
    engine: "built-in (IronCalc)",
    total_formulas: formulas,
    total_errors: errors,
    error_summary: summary,
    not_computed: unsupported,
    formula_warnings: warnings,
    values_written: write,
  }
}

/**
 * Добавить ячейки, которых в XML нет (части массива, растёкшиеся туда, где файл ячеек не хранит),
 * в свои строки по порядку столбцов.
 */
export function withCells(xml: string, addresses: string[], result: (address: string) => ExcelCalc.Outcome | undefined): string {
  let out = xml
  const sorted = addresses.map((address) => ({ address, ...ExcelAddress.parse(address) })).sort((a, b) => a.row - b.row || a.column - b.column)
  for (const cell of sorted) {
    const outcome = result(cell.address)
    if (!outcome || outcome.kind === "unsupported") continue
    const element = withValues(`<c r="${cell.address}"></c>`, () => outcome).replace(/^<c r="[^"]*"( t="\w+")?>/, `<c r="${cell.address}"$1>`)
    const row = out.match(new RegExp(`<row\\b[^>]*\\br="${cell.row}"[^>]*?(?:/>|>([\\s\\S]*?)</row>)`))
    if (row && row.index !== undefined) {
      const body = row[1] ?? ""
      const before = [...body.matchAll(/<c\b[^>]*\br="([A-Z]+)\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)].filter(
        (match) => ExcelAddress.columnNumber(match[1]) < cell.column,
      )
      const last = before.at(-1)
      const at = last?.index === undefined ? 0 : last.index + last[0].length
      const head = row[0].match(/^<row\b[^>]*?(?=\/?>)/)?.[0] ?? `<row r="${cell.row}"`
      const rebuilt = `${head}>${body.slice(0, at)}${element}${body.slice(at)}</row>`
      out = out.slice(0, row.index) + rebuilt + out.slice(row.index + row[0].length)
      continue
    }
    const next = [...out.matchAll(/<row\b[^>]*\br="(\d+)"/g)].find((match) => Number(match[1]) > cell.row)
    const insert = `<row r="${cell.row}">${element}</row>`
    if (next?.index !== undefined) out = out.slice(0, next.index) + insert + out.slice(next.index)
    else out = out.replace(/<\/sheetData>|<sheetData\s*\/>/, (tag) => (tag.endsWith("/>") ? `<sheetData>${insert}</sheetData>` : `${insert}</sheetData>`))
  }
  return out
}

/** Формула, как её разбирают на предупреждения: ссылки на таблицы — уже диапазонами. */
function seen(formula: string, tables: ExcelTables.Located[], sheet: string, cell: ExcelWorkbook.Cell): string {
  if (!ExcelTables.has(formula, tables)) return formula
  try {
    return ExcelTables.resolve(formula, tables, { sheet, row: cell.row, column: cell.column })
  } catch {
    return formula
  }
}

function quote(sheet: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`
}

/** Вписать в XML листа значения формул и растёкшихся массивов; ячейки без результата не меняются. */
export function withValues(xml: string, result: (address: string) => ExcelCalc.Outcome | undefined): string {
  return xml.replace(/<c\b([^>/]*)>([\s\S]*?)<\/c>/g, (whole, attributes: string, body: string) => {
    const address = OfficePackage.attribute(`<c${attributes}>`, "r")
    const outcome = address ? result(address) : undefined
    if (!outcome || outcome.kind === "unsupported") return whole
    const { type, text } =
      outcome.kind === "error"
        ? { type: "e", text: outcome.error }
        : typeof outcome.value === "number"
          ? { type: undefined, text: String(outcome.value) }
          : typeof outcome.value === "boolean"
            ? { type: "b", text: outcome.value ? "1" : "0" }
            : { type: "str", text: outcome.value }
    const head = attributes.replace(/\s+t="[^"]*"/, "") + (type ? ` t="${type}"` : "")
    const formula = body.match(/<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>)/)?.[0] ?? ""
    const rest = body.replace(/<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>)/, "").replace(/<v>[\s\S]*?<\/v>|<v\/>/, "")
    return `<c${head}>${formula}<v>${OfficePackage.escape(text)}</v>${rest}</c>`
  })
}

/** `fullCalcOnLoad="1"` в `<calcPr>`: Excel пересчитает книгу, открыв её. */
export function recalcOnLoad(xml: string): string {
  if (/<calcPr\b[^>]*fullCalcOnLoad=/.test(xml)) return xml.replace(/fullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"')
  if (/<calcPr\b/.test(xml)) return xml.replace(/<calcPr\b/, '<calcPr fullCalcOnLoad="1"')
  const anchor = xml.match(/<\/definedNames>|<\/externalReferences>|<\/sheets>|<sheets\s*\/>/)
  if (!anchor || anchor.index === undefined) return xml
  const at = anchor.index + anchor[0].length
  return `${xml.slice(0, at)}<calcPr fullCalcOnLoad="1"/>${xml.slice(at)}`
}

export * as ExcelRead from "./read.js"

import { OfficePackage } from "../package.js"
import { ExcelAddress } from "./address.js"
import { ExcelWorkbook } from "./workbook.js"

/**
 * Книга текстом для модели: листы с размерами, ячейки сеткой с адресами (формула — вместе с
 * сохранённым значением), объединения, имена и то, что в книге есть помимо ячеек, — чтобы модель
 * знала, что потеряет пересборка файла библиотекой.
 */
export async function read(file: string, only: { sheet?: string; range?: string }): Promise<string> {
  const pkg = await OfficePackage.open(file)
  const book = await ExcelWorkbook.load(pkg)
  const sheets = only.sheet ? book.sheets.filter((sheet) => sheet.name === only.sheet) : book.sheets
  if (only.sheet && sheets.length === 0)
    throw new Error(`No sheet "${only.sheet}". Sheets: ${book.sheets.map((sheet) => sheet.name).join(", ")}`)
  const lines = [`# ${file}`, "", "Sheets:"]
  for (const sheet of book.sheets)
    lines.push(
      `- ${sheet.name}: ${sheet.bounds.row ? `A1:${ExcelAddress.format(sheet.bounds)}` : "empty"}` +
        `${sheet.state === "visible" ? "" : ` (${sheet.state})`}`,
    )
  if (book.names.length) lines.push("", "Defined names:", ...book.names.map((item) => `- ${item.name} = ${item.ref}`))
  const extras = contents(book.parts)
  if (extras.length) lines.push("", "Also in the file (beyond cells):", ...extras.map((item) => `- ${item}`))
  for (const sheet of sheets) lines.push("", ...grid(sheet, book.formats, only.range))
  return lines.join("\n")
}

function grid(sheet: ExcelWorkbook.Sheet, formats: string[], text: string | undefined): string[] {
  if (!sheet.bounds.row) return [`## ${sheet.name}`, "", "(empty)"]
  const area = ExcelAddress.range(text ?? `A1:${ExcelAddress.format(sheet.bounds)}`, sheet.bounds)
  const head = `## ${sheet.name} — ${ExcelAddress.format(area.from)}:${ExcelAddress.format(area.to)}`
  const columns: number[] = []
  for (let column = area.from.column; column <= area.to.column; column++) columns.push(column)
  const rows = [
    `|   | ${columns.map(ExcelAddress.columnName).join(" | ")} |`,
    `|---|${columns.map(() => "---").join("|")}|`,
  ]
  for (let row = area.from.row; row <= area.to.row; row++) {
    const cells = columns.map((column) => sheet.cells.get(ExcelAddress.format({ row, column })))
    if (cells.every((cell) => cell === undefined)) continue
    rows.push(`| ${row} | ${cells.map((cell) => (cell ? shown(cell, formats) : "")).join(" | ")} |`)
  }
  const merges = sheet.merges.length ? ["", `Merged: ${sheet.merges.join(", ")}`] : []
  return [head, "", ...rows, ...merges]
}

function shown(cell: ExcelWorkbook.Cell, formats: string[]): string {
  const value = display(cell.value, formats[cell.style] ?? "")
  const text = cell.formula === undefined ? value : `=${cell.formula}${cell.array ? " {array}" : ""} → ${value || "?"}`
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, "↵")
}

function display(value: ExcelWorkbook.Value, format: string): string {
  if (value === null) return ""
  if (typeof value === "object") return value.error
  if (typeof value === "number" && ExcelWorkbook.isDateFormat(format))
    return `${value} (${ExcelWorkbook.serialDate(value)})`
  if (typeof value === "string") return JSON.stringify(value)
  return String(value)
}

const KINDS: readonly (readonly [RegExp, string])[] = [
  [/^xl\/charts\/chart\d*\.xml$/, "charts"],
  [/^xl\/pivotTables\//, "pivot tables"],
  [/^xl\/slicers\//, "slicers"],
  [/^xl\/drawings\/drawing\d*\.xml$/, "drawings (shapes, text boxes, pictures or charts on sheets)"],
  [/^xl\/media\//, "images"],
  [/^xl\/vbaProject\.bin$/, "VBA macros"],
  [/^xl\/threadedComments\//, "threaded comments"],
  [/^xl\/comments\d*\.xml$/, "notes (comments)"],
  [/^xl\/tables\//, "tables (ListObjects)"],
  [/^xl\/externalLinks\//, "links to other workbooks"],
]

/** Что в файле есть помимо ячеек и стилей — по частям архива. */
export function contents(parts: readonly string[]): string[] {
  return KINDS.flatMap(([pattern, label]) => {
    const count = parts.filter((part) => pattern.test(part)).length
    return count ? [`${label}: ${count} part${count === 1 ? "" : "s"}`] : []
  })
}

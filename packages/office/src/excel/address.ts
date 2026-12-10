export * as ExcelAddress from "./address.js"

/** Адреса ячеек Excel: столбец буквами, строка числом, оба с 1. */

export function columnName(column: number): string {
  let name = ""
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26))
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name
  return name
}

export function columnNumber(name: string): number {
  return [...name.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0)
}

export type Cell = { readonly row: number; readonly column: number }

export function parse(address: string): Cell {
  const match = address.replace(/\$/g, "").match(/^([A-Za-z]{1,3})(\d+)$/)
  if (!match) throw new Error(`Not a cell address: ${address}`)
  return { row: Number(match[2]), column: columnNumber(match[1]) }
}

export function format(cell: Cell): string {
  return `${columnName(cell.column)}${cell.row}`
}

export type Range = { readonly from: Cell; readonly to: Cell }

/** `B2:D9`, `B2` или целые столбцы/строки (`A:C`, `2:5`); `bounds` — где лист кончается. */
export function range(text: string, bounds: Cell): Range {
  const [first, second = first] = text.replace(/\$/g, "").split(":")
  const end = (part: string, fallback: "start" | "end"): Cell => {
    if (/^[A-Za-z]{1,3}$/.test(part))
      return { column: columnNumber(part), row: fallback === "start" ? 1 : bounds.row }
    if (/^\d+$/.test(part)) return { row: Number(part), column: fallback === "start" ? 1 : bounds.column }
    return parse(part)
  }
  const a = end(first, "start")
  const b = end(second, "end")
  return {
    from: { row: Math.min(a.row, b.row), column: Math.min(a.column, b.column) },
    to: { row: Math.max(a.row, b.row), column: Math.max(a.column, b.column) },
  }
}

/**
 * Сдвинуть относительные ссылки формулы (общие формулы листа хранят текст только у первой
 * ячейки). Ссылки внутри строковых литералов и имена функций (`LOG10(`) не трогаются.
 */
export function shift(formula: string, rows: number, columns: number): string {
  return formula
    .split(/("(?:[^"]|"")*")/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(
            /(^|[^A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g,
            (whole, before: string, fixedColumn: string, column: string, fixedRow: string, row: string) => {
              const nextColumn = fixedColumn ? columnNumber(column) : columnNumber(column) + columns
              const nextRow = fixedRow ? Number(row) : Number(row) + rows
              if (nextColumn < 1 || nextRow < 1) return `${before}#REF!`
              return `${before}${fixedColumn}${columnName(nextColumn)}${fixedRow}${nextRow}`
            },
          ),
    )
    .join("")
}

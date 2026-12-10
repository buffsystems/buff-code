export * as ExcelTables from "./tables.js"

import { ExcelAddress } from "./address.js"
import type { ExcelWorkbook } from "./workbook.js"

/**
 * Структурные ссылки на таблицы (`Sales[Amount]`, `[@Price]`, `Sales[[#Totals],[V]]`) → обычные
 * диапазоны: движок пересчёта таблиц не знает. Ссылку, которую перевести не удалось, называет
 * ошибка — такая формула остаётся «не вычисленной».
 */

export interface Located {
  readonly sheet: string
  readonly table: ExcelWorkbook.Table
}

const SPECIAL = new Set(["#all", "#data", "#headers", "#totals", "#this row"])

/** Есть ли в формуле структурные ссылки (вне строк и имён листов): `X[…]`, `[…]` или имя таблицы. */
export function has(formula: string, tables: Located[] = []): boolean {
  const bare = stripQuoted(formula)
  if (/(?:^|[^A-Za-z0-9_.!\]])\[|[A-Za-z_\\][\w.]*\[/.test(bare)) return true
  return tables.some((item) => new RegExp(`(?<![\\w.!'])${escapeName(item.table.name)}(?![\\w.(\\[!])`, "i").test(bare))
}

/** Формула с диапазонами вместо структурных ссылок; `at` — ячейка, где стоит формула. */
export function resolve(formula: string, tables: Located[], at: { sheet: string; row: number; column: number }): string {
  let out = ""
  let i = 0
  while (i < formula.length) {
    const char = formula[i]
    if (char === '"' || char === "'") {
      const end = closingQuote(formula, i, char)
      out += formula.slice(i, end + 1)
      i = end + 1
      continue
    }
    const bareName = char !== "[" ? bareTable(formula, i, out, tables) : undefined
    if (bareName) {
      // Имя таблицы без скобок — её строки данных: `COUNTA(Sales)` = `COUNTA(Sales[#Data])`.
      out += range(bareName.located, "#Data", at)
      i += bareName.length
      continue
    }
    if (char !== "[") {
      out += char
      i++
      continue
    }
    const name = out.match(/[A-Za-z_\\][\w.]*$/)?.[0] ?? ""
    const end = closingBracket(formula, i)
    const inner = formula.slice(i + 1, end)
    const table = name
      ? tables.find((item) => item.table.name.toLowerCase() === name.toLowerCase())
      : tables.find((item) => item.sheet === at.sheet && inside(item.table.ref, at))
    if (!table) throw new Error(name ? `table "${name}" is not in the workbook` : `[${inner}] is outside any table`)
    out = out.slice(0, out.length - name.length) + range(table, inner, at)
    i = end + 1
  }
  return out
}

function range(located: Located, inner: string, at: { row: number; column: number }): string {
  const { table, sheet } = located
  const [first, last] = table.ref.split(":").map(ExcelAddress.parse)
  const bottom = last ?? first
  const items = parts(inner)
  const specials = items.filter((item) => SPECIAL.has(item.toLowerCase()))
  const columns = items.filter((item) => !SPECIAL.has(item.toLowerCase()) && item !== ":")
  const dataTop = first.row + table.headerRows
  const dataBottom = bottom.row - table.totalsRows
  let top = dataTop
  let end = dataBottom
  const wants = (name: string) => specials.some((item) => item.toLowerCase() === name)
  if (wants("#this row")) {
    if (at.row < dataTop || at.row > dataBottom) throw new Error(`[@…] is used outside the rows of table ${table.name}`)
    top = end = at.row
  } else if (wants("#all")) {
    top = first.row
    end = bottom.row
  } else if (specials.length) {
    const rows = [
      wants("#headers") && table.headerRows ? [first.row, first.row] : undefined,
      wants("#data") ? [dataTop, dataBottom] : undefined,
      wants("#totals") && table.totalsRows ? [bottom.row, bottom.row] : undefined,
    ].filter((item): item is number[] => !!item)
    if (!rows.length) throw new Error(`table ${table.name} has no ${specials.join(", ")} row`)
    top = Math.min(...rows.map((item) => item[0]))
    end = Math.max(...rows.map((item) => item[1]))
  }
  const index = (name: string) => {
    const found = table.columns.findIndex((column) => column.toLowerCase() === name.toLowerCase())
    if (found < 0) throw new Error(`table ${table.name} has no column "${name}"`)
    return first.column + found
  }
  const left = columns.length ? index(columns[0]) : first.column
  const right = columns.length ? index(columns[columns.length - 1]) : bottom.column
  const quoted = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`
  const cell = (row: number, column: number) => `$${ExcelAddress.columnName(column)}$${row}`
  const from = cell(top, Math.min(left, right))
  const to = cell(end, Math.max(left, right))
  return `${quoted}!${from === to ? from : `${from}:${to}`}`
}

/** Части внутри скобок: `@Col`, `Col`, `[#Data],[Col]`, `[A]:[B]`, `@[Col]` → имена и `:`. */
function parts(inner: string): string[] {
  const text = inner.trim()
  if (text.startsWith("@")) return ["#This Row", ...parts(text.slice(1))].filter(Boolean)
  if (!text.startsWith("[")) return text ? [unescape(text)] : []
  const found: string[] = []
  let i = 0
  while (i < text.length) {
    if (text[i] === "[") {
      const end = closingBracket(text, i)
      found.push(unescape(text.slice(i + 1, end).trim()))
      i = end + 1
    } else {
      if (text[i] === ":") found.push(":")
      i++
    }
  }
  return found
}

/** В именах столбцов `'` экранирует следующий символ (`'#`, `'[`, `']`, `''`). */
function unescape(name: string): string {
  return name.replace(/'(.)/g, "$1")
}

function closingBracket(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === "'") i++
    else if (text[i] === "[") depth++
    else if (text[i] === "]" && --depth === 0) return i
  }
  throw new Error(`unbalanced [ in ${text}`)
}

function closingQuote(text: string, start: number, quote: string): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] !== quote) continue
    if (text[i + 1] === quote) i++
    else return i
  }
  return text.length - 1
}

/** Формула без содержимого строк и имён листов в кавычках. */
function stripQuoted(formula: string): string {
  return formula.replace(/"(?:[^"]|"")*"/g, '""').replace(/'(?:[^']|'')*'/g, "''")
}

function escapeName(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Имя таблицы, стоящее с позиции `i` само по себе (не часть имени, не функция, не `X[`). */
function bareTable(formula: string, i: number, before: string, tables: Located[]) {
  if (/[\w.!\\]$/.test(before)) return undefined
  const word = formula.slice(i).match(/^[A-Za-z_\\][\w.]*/)?.[0]
  if (!word) return undefined
  const next = formula[i + word.length]
  if (next === "(" || next === "[" || next === "!") return undefined
  const located = tables.find((item) => item.table.name.toLowerCase() === word.toLowerCase())
  return located ? { located, length: word.length } : undefined
}

function inside(ref: string, at: { row: number; column: number }): boolean {
  const [first, last] = ref.split(":").map(ExcelAddress.parse)
  const bottom = last ?? first
  return at.row >= first.row && at.row <= bottom.row && at.column >= first.column && at.column <= bottom.column
}

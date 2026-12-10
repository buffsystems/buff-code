export * as ExcelCalc from "./calc.js"

import { ExcelAddress } from "./address.js"
import { ExcelEngine } from "./engine.js"
import { ExcelFunctions } from "./functions.js"
import { ExcelLint } from "./lint.js"
import { ExcelTables } from "./tables.js"
import type { ExcelWorkbook } from "./workbook.js"

/**
 * Пересчёт формул книги без Excel и LibreOffice — движком IronCalc. Книга переносится в него
 * ячейка за ячейкой: константы, формулы (ссылки на таблицы — переведёнными в диапазоны), имена.
 * Формула, которую движок не считает (связь с другой книгой, функция, которой он не знает), —
 * «не вычислена»: в её ячейке и для зависимых формул остаётся сохранённое значение.
 */

export type Outcome =
  | { readonly kind: "value"; readonly value: number | string | boolean }
  | { readonly kind: "error"; readonly error: string; readonly detail?: string }
  | { readonly kind: "unsupported"; readonly reason: string }

type Model = InstanceType<ReturnType<typeof ExcelEngine.load>["Model"]>

interface Target {
  readonly sheet: number
  readonly name: string
  readonly cell: ExcelWorkbook.Cell
}

const HELPER = "__buff_exact"

/** Результаты по ключу `Лист!A1`: для ячеек с формулами и для ячеек, куда растекается массив. */
export function calculate(book: ExcelWorkbook.Workbook): Map<string, Outcome> {
  const results = new Map<string, Outcome>()
  if (!book.sheets.length) return results
  const engine = ExcelEngine.load()
  // NOW() и TODAY() — по часам пользователя, как в его Excel.
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone
  const model = new engine.Model("book", "en", engine.getAllTimezones().includes(local) ? local : "UTC", "en")
  model.pauseEvaluation()
  book.sheets.forEach((sheet, index) => {
    if (index) model.newSheet()
    model.renameSheet(index, sheet.name)
  })
  for (const name of book.names) {
    if (name.name.startsWith("_xlnm.")) continue
    try {
      model.newDefinedName(name.name, name.scope ?? null, name.ref)
    } catch {
      // Имя, которое движок не принял, просто не определено: формулы с ним дадут #NAME?.
    }
  }
  const tables = book.sheets.flatMap((sheet) => sheet.tables.map((table) => ({ sheet: sheet.name, table })))
  const targets: Target[] = []
  const skipped: Target[] = []
  book.sheets.forEach((sheet, index) => {
    const spill = spillArea(sheet)
    for (const cell of sheet.cells.values()) {
      const target = { sheet: index, name: sheet.name, cell }
      if (cell.formula === undefined) {
        if (spill.has(cell.address)) targets.push(target)
        else model.setUserInput(index, cell.row, cell.column, constant(cell.value))
        continue
      }
      const prepared = prepare(cell.formula, tables, { sheet: sheet.name, row: cell.row, column: cell.column })
      if (typeof prepared !== "string") {
        results.set(key(target), prepared)
        skipped.push(target)
        model.setUserInput(index, cell.row, cell.column, constant(cell.value))
        continue
      }
      write(model, target, prepared)
      targets.push(target)
    }
    for (const address of spill) {
      if (sheet.cells.has(address)) continue
      const at = ExcelAddress.parse(address)
      targets.push({ sheet: index, name: sheet.name, cell: { address, ...at, value: null, style: 0 } })
    }
  })
  const helper = book.sheets.length
  model.newSheet()
  model.renameSheet(helper, HELPER)
  targets.forEach((target, i) => exactProbe(model, helper, i + 1, target))
  model.resumeEvaluation()
  model.evaluate()
  // Ячейки, которые движок не посчитал, получают сохранённые значения, и книга считается заново:
  // так зависимые формулы видят то же, что увидит Excel.
  const first = targets.map((target, i) => read(model, helper, i + 1, target))
  const unsupported = targets.filter((target, i) => first[i].kind === "unsupported" && target.cell.formula !== undefined)
  const final = unsupported.length ? recompute(model, unsupported, targets, first, helper) : first
  targets.forEach((target, i) => results.set(key(target), final[i]))
  return results
}

function recompute(model: Model, unsupported: Target[], targets: Target[], first: Outcome[], helper: number): Outcome[] {
  const reasons = new Map(unsupported.map((target) => [target, first[targets.indexOf(target)]]))
  for (const target of unsupported) model.setUserInput(target.sheet, target.cell.row, target.cell.column, constant(target.cell.value))
  model.evaluate()
  return targets.map((target, i) => reasons.get(target) ?? read(model, helper, i + 1, target))
}

function key(target: Target): string {
  return `${target.name}!${target.cell.address}`
}

/** Ячейки, куда растекается формула массива (кроме её самой): их значения даёт движок. */
function spillArea(sheet: ExcelWorkbook.Sheet): Set<string> {
  const area = new Set<string>()
  for (const cell of sheet.cells.values()) {
    if (!cell.arrayRef) continue
    const [from, to] = cell.arrayRef.split(":").map(ExcelAddress.parse)
    for (let row = from.row; row <= (to ?? from).row; row++)
      for (let column = from.column; column <= (to ?? from).column; column++)
        if (row !== cell.row || column !== cell.column) area.add(ExcelAddress.format({ row, column }))
  }
  return area
}

/** Текст формулы для движка, или итог, если считать её нельзя. */
function prepare(formula: string, tables: ExcelTables.Located[], at: { sheet: string; row: number; column: number }): string | Outcome {
  if (formula.startsWith("=")) return { kind: "error", error: "#ERROR!", detail: 'the formula text starts with "=" — store it without one' }
  if (/\[\d+\]/.test(formula.replace(/"(?:[^"]|"")*"/g, ""))) return { kind: "unsupported", reason: "link to another workbook" }
  if (!balanced(formula)) return { kind: "error", error: "#ERROR!", detail: "the parentheses do not match" }
  if (!ExcelTables.has(formula, tables)) return formula
  try {
    return ExcelTables.resolve(formula, tables, at)
  } catch (error) {
    // Неверное имя таблицы или столбца — ошибка автора; Excel не даст сохранить такую формулу.
    return { kind: "error", error: "#REF!", detail: `table reference: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * Формула в ячейку. Обычная (без признака массива) — с неявным пересечением `@`, как её читает
 * Excel: диапазон в операции и результат-массив дают одно значение, а не растекаются.
 */
function write(model: Model, target: Target, formula: string): void {
  const { cell } = target
  if (cell.array && !cell.dynamic && cell.arrayRef) {
    const [from, to] = cell.arrayRef.split(":").map(ExcelAddress.parse)
    const end = to ?? from
    model.setUserArrayFormula(target.sheet, cell.row, cell.column, end.column - from.column + 1, end.row - from.row + 1, `=${formula}`)
    return
  }
  model.setUserInput(target.sheet, cell.row, cell.column, cell.array ? `=${formula}` : `=${ExcelLint.asExcelReadsIt(formula)}`)
}

function constant(value: ExcelWorkbook.Value): string {
  if (value === null) return ""
  if (typeof value === "number") return String(value)
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE"
  if (typeof value === "string") return `'${value}`
  return value.error
}

/**
 * Точное число: движок отдаёт значения только отформатированными (до 15 знаков). Поэтому на
 * служебном листе число X раскладывается формулами на целые части: показатель E, старшие и
 * младшие 26 бит мантиссы и знак. Умножение на степень двойки точное, целые печатаются без потерь.
 */
function exactProbe(model: Model, helper: number, row: number, target: Target): void {
  const sheet = `'${target.name.replace(/'/g, "''")}'`
  const x = `${sheet}!$${ExcelAddress.columnName(target.cell.column)}$${target.cell.row}`
  const set = (column: number, formula: string) => model.setUserInput(helper, row, column, formula)
  // Отрицательные целые форматтер движка печатает неверно (−1 → «1»): показатель сдвинут на +1100, знак на +1.
  // Ноль — по ошибке LOG(0): сравнение `=0` движок делает с допуском и 1E-301 считает нулём.
  set(1, `=IF(ISNUMBER(${x}),IFERROR(INT(LOG(ABS(${x}),2)),0)+1100,"")`)
  // Множитель 2^K — двумя шагами: у очень малых и очень больших чисел 2^K в одно действие переполнится.
  const k = `(1153-A${row})`
  set(2, `=IF(ISNUMBER(${x}),ABS(${x})*2^INT(${k}/2)*2^(${k}-INT(${k}/2)),"")`)
  set(3, `=IF(ISNUMBER(${x}),INT(B${row}/2^26),"")`)
  set(4, `=IF(ISNUMBER(${x}),B${row}-C${row}*2^26,"")`)
  set(5, `=IF(ISNUMBER(${x}),SIGN(${x})+1,"")`)
  model.updateRangeStyle({ sheet: helper, row, column: 1, width: 5, height: 1 } as never, "num_fmt", "0")
}

function read(model: Model, helper: number, row: number, target: Target): Outcome {
  const { cell } = target
  const type = model.getCellType(target.sheet, cell.row, cell.column)
  const text = model.getFormattedCellValue(target.sheet, cell.row, cell.column)
  if (type === 16) return failure(text, model.getCellContent(target.sheet, cell.row, cell.column))
  if (type === 4) return { kind: "value", value: text === "TRUE" }
  if (type === 2) return { kind: "value", value: text }
  const part = (column: number) => Number(model.getFormattedCellValue(helper, row, column))
  const [exponent, high, low, sign] = [part(1) - 1100, part(3), part(4), part(5) - 1]
  if ([exponent, high, low, sign].every(Number.isFinite)) {
    const scale = exponent - 53
    const half = Math.trunc(scale / 2)
    return { kind: "value", value: sign * (high * 2 ** 26 + low) * 2 ** half * 2 ** (scale - half) }
  }
  const approximate = Number(text)
  return { kind: "value", value: Number.isFinite(approximate) ? approximate : 0 }
}

/** Ошибка движка → ошибка Excel с пояснением, или «не вычислено», если дело в движке. */
function failure(error: string, content: string): Outcome {
  if (error === "#CIRC!") return { kind: "error", error: "#REF!", detail: "circular reference" }
  if (error === "#N/IMPL!") return { kind: "unsupported", reason: `a function the built-in engine does not implement (${functions(content.toUpperCase()).join(", ")})` }
  if (error === "#ERROR!") return { kind: "error", error: "#ERROR!", detail: "the formula cannot be parsed" }
  if (error === "#NAME?") {
    // Функции, которых движок не знает, он оставляет строчными буквами.
    const unknown = [...new Set([...content.matchAll(/(?<![\w.])([a-z_][a-z0-9_.]*)\(/g)].map((match) => match[1].toUpperCase().replace(/^_XLFN\.(_XLWS\.)?/, "")))]
    const real = unknown.filter((name) => ExcelFunctions.ALL.has(name))
    if (real.length) return { kind: "unsupported", reason: `function ${real.join(", ")}` }
    if (unknown.length) return { kind: "error", error: "#NAME?", detail: `unknown function ${unknown.join(", ")}` }
    return { kind: "error", error: "#NAME?", detail: "unknown name" }
  }
  return { kind: "error", error }
}

function functions(formula: string): string[] {
  return [...new Set([...formula.matchAll(/([A-Z][A-Z0-9.]*)\(/g)].map((match) => match[1]))]
}

/** Скобки вне строк и имён листов закрыты: движок незакрытую скобку молча дописывает. */
function balanced(formula: string): boolean {
  let depth = 0
  for (const char of formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, "")) {
    if (char === "(") depth++
    if (char === ")" && --depth < 0) return false
  }
  return depth === 0
}

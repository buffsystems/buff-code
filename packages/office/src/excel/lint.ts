export * as ExcelLint from "./lint.js"

import { ExcelEngine } from "./engine.js"
import { ExcelFunctions } from "./functions.js"

/**
 * Формула глазами Excel. Обычная формула (не формула массива) в файле без признака динамического
 * массива — а такие пишет ExcelJS — считается по старым правилам: диапазон в операции даёт одну
 * ячейку (неявное пересечение), функция-массив — первое значение. Здесь из этого выводятся
 * предупреждения и формула с `@`, которую движок посчитает так же, как Excel. Отдельно —
 * функции новее 2007 года без префикса `_xlfn.`: в Excel это `#NAME?`.
 */

type Token = ReturnType<ReturnType<typeof ExcelEngine.load>["getTokens"]>[number]

const OPERATORS = new Set(["Compare", "Addition", "Product", "Power", "And", "Percent"])

interface Scan {
  readonly tokens: Token[]
  readonly warnings: string[]
  /** Диапазоны в операциях обычной формулы — их Excel пересекает со строкой или столбцом ячейки. */
  readonly intersected: Token[]
}

function scan(formula: string, legacy: boolean): Scan | undefined {
  let tokens: Token[]
  try {
    tokens = ExcelEngine.load().getTokens(formula)
  } catch {
    return undefined
  }
  const warnings: string[] = []
  const intersected: Token[] = []
  const stack: (string | undefined)[] = []
  tokens.forEach((item, i) => {
    const name = ident(item.token)
    if (name !== undefined && tokens[i + 1]?.token === "LeftParenthesis") {
      const upper = name.toUpperCase()
      const bare = upper.replace(/^_XLFN\.(_XLWS\.)?/, "")
      if (ExcelFunctions.FUTURE.has(upper)) {
        const prefix = upper === "FILTER" || upper === "SORT" ? "_xlfn._xlws." : "_xlfn."
        warnings.push(`${upper} must be written ${prefix}${upper} in the file, or Excel shows #NAME?`)
      }
      if (legacy && ExcelFunctions.SPILLING.has(bare) && stack.every((entry) => entry === undefined))
        warnings.push(
          `${bare} returns an array, but this is a regular formula: Excel shows only its first value. Make the cell an array formula whose range covers the whole result, or wrap it in a function that takes the array (SUM, COUNTA, INDEX…)`,
        )
    }
    if (item.token === "LeftParenthesis") stack.push(ident(tokens[i - 1]?.token)?.toUpperCase().replace(/^_XLFN\.(_XLWS\.)?/, ""))
    if (item.token === "RightParenthesis") stack.pop()
    if (!legacy || !isRange(item.token)) return
    if (!operator(tokens[i - 1]?.token) && !operator(tokens[i + 1]?.token)) return
    const inner = stack.findLast((entry) => entry !== undefined)
    if (inner && ExcelFunctions.ARRAY_NATIVE.has(inner)) return
    intersected.push(item)
    warnings.push(
      `${formula.slice(item.start, item.end)} is used in an operation in a regular formula: Excel takes one cell of it (implicit intersection) or shows #VALUE!. Make the cell an array formula, or use SUMPRODUCT`,
    )
  })
  warnings.push(...parameterNames(tokens))
  return { tokens, warnings: [...new Set(warnings)], intersected }
}

/** Что Excel прочтёт в формуле иначе, чем, скорее всего, задумано. */
export function lint(formula: string, legacy: boolean): string[] {
  if (formula.startsWith("=")) return []
  return scan(formula, legacy)?.warnings ?? []
}

/**
 * Обычная формула так, как её считает Excel: `@` перед каждым диапазоном в операции и перед
 * формулой целиком (результат-диапазон или массив даёт одно значение).
 */
export function asExcelReadsIt(formula: string): string {
  const found = scan(formula, true)
  let out = formula
  for (const item of (found?.intersected ?? []).toReversed()) out = `${out.slice(0, item.start)}@${out.slice(item.start)}`
  // `@` перед формулой — только если она начинается со ссылки, имени или функции: перед знаком
  // или числом он не нужен, а `@-@A1:A5` движок не разбирает.
  const first = found?.tokens[0]?.token
  const leads = first !== undefined && (isRange(first) || ident(first) !== undefined || (typeof first === "object" && first !== null && "Reference" in first))
  return leads && !out.startsWith("@") ? `@${out}` : out
}

/**
 * Имена параметров LET и LAMBDA в файле пишутся с `_xlpm.` (`_xlfn.LET(_xlpm.x,2,_xlpm.x*3)`);
 * без него Excel их не узнаёт.
 */
function parameterNames(tokens: Token[]): string[] {
  const found: string[] = []
  tokens.forEach((item, i) => {
    const name = ident(item.token)?.toUpperCase().replace(/^_XLFN\./, "")
    if ((name !== "LET" && name !== "LAMBDA") || tokens[i + 1]?.token !== "LeftParenthesis") return
    // Аргументы верхнего уровня этого вызова: у LET имена — 1-й, 3-й, …; у LAMBDA — все, кроме последнего.
    const args: Token[][] = [[]]
    let depth = 0
    for (const next of tokens.slice(i + 2)) {
      if (next.token === "LeftParenthesis" || next.token === "LeftBrace") depth++
      if (next.token === "RightParenthesis" || next.token === "RightBrace") {
        if (depth === 0) break
        depth--
      }
      if (depth === 0 && next.token === "Comma") args.push([])
      else args[args.length - 1].push(next)
    }
    const names = name === "LET" ? args.filter((_, index) => index % 2 === 0 && index < args.length - 1) : args.slice(0, -1)
    for (const arg of names) {
      const parameter = arg.length === 1 ? ident(arg[0].token) : undefined
      if (parameter && !parameter.toLowerCase().startsWith("_xlpm."))
        found.push(`the ${name} parameter ${parameter} must be written _xlpm.${parameter} in the file, or Excel does not recognise it`)
    }
  })
  return found
}

function ident(token: Token["token"] | undefined): string | undefined {
  return token && typeof token === "object" && "Ident" in token ? String(token.Ident) : undefined
}

function isRange(token: Token["token"]): boolean {
  return typeof token === "object" && token !== null && "Range" in token
}

function operator(token: Token["token"] | undefined): boolean {
  if (token === undefined) return false
  if (typeof token === "string") return OPERATORS.has(token)
  return typeof token === "object" && token !== null && Object.keys(token).some((key) => OPERATORS.has(key))
}

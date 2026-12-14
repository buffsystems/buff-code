export * as InstructionRules from "./rules.js"

import { Glob } from "@opencode/util/glob"
import { ConfigMarkdown } from "../config/markdown.js"
import type { InstructionFiles } from "./files.js"

/**
 * Buff (#1137): правила — файлы `*.md` в каталогах правил: у пользователя (`<настройки>/rules/`),
 * затем у проекта (`.buff/rules/` и, для совместимости, `.claude/rules/`), со вложенными
 * каталогами. Правило без `paths` в шапке загружается в начале чата; правило с `paths` — когда
 * агент касается файла, подходящего под один из его шаблонов. Шапка модели не идёт; из неё
 * читается только `paths`, а шапка, которую не разобрать, — как будто её нет.
 */
export interface Parsed {
  readonly content: string
  readonly paths?: readonly string[]
}

const list = (value: unknown): string[] | undefined => {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : undefined
  const paths = items?.flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : []))
  return paths?.length ? paths : undefined
}

export function parse(text: string): Parsed {
  if (!/^---\r?\n/.test(text)) return { content: text }
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "")
  try {
    const paths = list((ConfigMarkdown.parse(text).data as { paths?: unknown }).paths)
    return { content: body, ...(paths ? { paths } : {}) }
  } catch {
    return { content: body }
  }
}

export type Budget = Pick<InstructionFiles.Limits, "rulesMaxExpandedPatterns" | "rulesMaxExpandedBytes">

/**
 * Подходит ли путь (от корня проекта) под шаблоны правила. Скобки раскрываются в общий бюджет
 * правила; шаблон, который в него не поместился, берётся как написан — и не подходит ни к чему.
 */
export function matcher(patterns: readonly string[], budget: Budget): (path: string) => boolean {
  const spent = { patterns: 0, bytes: 0 }
  const compiled = patterns.map((pattern) => {
    const expanded = pattern.includes("{") ? Glob.braces(pattern) : [pattern]
    if (expanded.length === 1) return { pattern, nobrace: false }
    const bytes = expanded.reduce((sum, item) => sum + Buffer.byteLength(item), 0)
    const fits =
      spent.patterns + expanded.length <= budget.rulesMaxExpandedPatterns &&
      spent.bytes + bytes <= budget.rulesMaxExpandedBytes
    if (fits) {
      spent.patterns += expanded.length
      spent.bytes += bytes
    }
    return { pattern, nobrace: !fits }
  })
  return (path) =>
    compiled.some((item) =>
      item.nobrace ? Glob.matchLiteralBraces(item.pattern, path) : Glob.match(item.pattern, path),
    )
}

/** Порядок чтения: правила пользователя, затем проекта; внутри — по пути. */
export function ordered<A extends { readonly path: string; readonly scope: "global" | "project" }>(
  rules: readonly A[],
) {
  const rank = (rule: A) => (rule.scope === "global" ? 0 : 1)
  return [...rules].sort((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

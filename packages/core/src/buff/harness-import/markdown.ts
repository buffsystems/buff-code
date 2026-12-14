// Buff (#1138): шапка YAML у файлов команд, агентов и памяти Claude Code и Codex. Сломанная шапка —
// причина для человека со строкой, где ошибка, а не падение переноса. Pure.
import type { BuffI18n } from "@opencode/schema/buff-i18n"
import matter from "gray-matter"
import { ConfigMarkdown } from "../../config/markdown.js"

export type Parsed = { ok: true; data: Record<string, unknown>; body: string } | { ok: false; reason: string }

// Без кэша gray-matter (он включён, когда настроек нет): разобранный с ошибкой текст из кэша вернулся
// бы целиком как текст без шапки.
const parse = (content: string) => matter(content, {})

/** Поля-текст шапки: их Claude Code пишет одной строкой, часто без кавычек. */
const PROSE = ["name", "description"]

/**
 * Описание без кавычек с «#номер» — для YAML комментарий: значение обрезается или пропадает. Claude Code
 * пишет его как текст, так что такое поле берётся строкой целиком (#1138: 14 из 263 записей памяти).
 */
function prose(content: string, data: Record<string, unknown>): Record<string, unknown> {
  const head = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ""
  const kept = { ...data }
  for (const line of head.split(/\r?\n/)) {
    const found = line.match(/^([A-Za-z_][\w-]*):[ \t]+(\S.*?)\s*$/)
    if (!found || !PROSE.includes(found[1]!)) continue
    const raw = found[2]!
    if (/^["'[{|>&*!]/.test(raw) || !/(^|\s)#/.test(raw)) continue
    kept[found[1]!] = raw
  }
  return kept
}

export function frontmatter(content: string, t: BuffI18n.T): Parsed {
  try {
    // Как читает ядро: значение с двоеточием без кавычек — вторая попытка (`ConfigMarkdown.sanitize`).
    const parsed = (() => {
      try {
        return parse(content)
      } catch (err) {
        const retry = ConfigMarkdown.sanitize(content)
        if (retry === content) throw err
        try {
          return parse(retry)
        } catch {
          throw err
        }
      }
    })()
    const data = prose(
      content,
      parsed.data && typeof parsed.data === "object" ? (parsed.data as Record<string, unknown>) : {},
    )
    return { ok: true, data, body: parsed.content.replace(/^\r?\n/, "") }
  } catch (err) {
    // Строка в файле: шапка начинается со второй строки и кончается строкой `---`.
    const mark = (err as { mark?: { line?: number } }).mark?.line
    const end = content.split("\n").findIndex((line, index) => index > 0 && /^---\s*$/.test(line)) + 1
    const line = typeof mark === "number" ? Math.min(mark + 2, end > 0 ? end : mark + 2) : undefined
    return {
      ok: false,
      reason: line ? t("broken YAML header, line {line}", { line }) : t("broken YAML header"),
    }
  }
}

/** Значение шапки строкой YAML: в кавычках, когда без них оно прочиталось бы иначе. */
export function yamlValue(value: string): string {
  return /^[\w./@ -]+$/.test(value) &&
    !/^(true|false|null|yes|no|~|-?\d+(\.\d+)?)$/i.test(value) &&
    value.trim() === value
    ? value
    : JSON.stringify(value)
}

/** Файл Markdown со шапкой: только заданные поля, в данном порядке. */
export function markdownFile(
  fields: readonly (readonly [string, string | number | undefined])[],
  body: string,
): string {
  const head = fields.flatMap(([key, value]) =>
    value === undefined || value === "" ? [] : [`${key}: ${typeof value === "number" ? value : yamlValue(value)}`],
  )
  const text = body.trim()
  return head.length ? `---\n${head.join("\n")}\n---\n${text ? `\n${text}\n` : ""}` : `${text}\n`
}

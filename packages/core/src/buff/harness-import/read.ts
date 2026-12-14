// Buff (#1138): чтение файлов Claude Code и Codex — только чтение, никогда запись. Сломанный JSON или
// TOML — причина для человека со строкой, где ошибка; файла нет — его нет, это не ошибка.
import { readdir, readFile, realpath, stat } from "node:fs/promises"
import path from "node:path"
import { parse, type ParseError } from "jsonc-parser"
import type { BuffI18n } from "@opencode/schema/buff-i18n"

export type Read = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } | undefined

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const lineAt = (text: string, offset: number) => text.slice(0, offset).split("\n").length

export const text = (file: string): Promise<string | undefined> => readFile(file, "utf8").catch(() => undefined)

export function jsonOf(content: string, t: BuffI18n.T): Exclude<Read, undefined> {
  const errors: ParseError[] = []
  const value: unknown = parse(content, errors, { allowTrailingComma: true })
  if (errors.length)
    return { ok: false, reason: t("broken JSON, line {line}", { line: lineAt(content, errors[0]!.offset) }) }
  return record(value) ? { ok: true, value } : { ok: false, reason: t("expected a JSON object") }
}

export function tomlOf(content: string, t: BuffI18n.T): Exclude<Read, undefined> {
  try {
    const value: unknown = Bun.TOML.parse(content)
    return record(value) ? { ok: true, value } : { ok: false, reason: t("broken TOML") }
  } catch (err) {
    // Строка, которую называет разборщик, бывает за концом файла: тогда без строки.
    const line = (err as { line?: number }).line
    const lines = content.split("\n").length
    return {
      ok: false,
      reason:
        typeof line === "number" && line >= 1 && line <= lines
          ? t("broken TOML, line {line}", { line })
          : t("broken TOML"),
    }
  }
}

export async function json(file: string, t: BuffI18n.T): Promise<Read> {
  const content = await text(file)
  return content === undefined ? undefined : jsonOf(content, t)
}

export async function toml(file: string, t: BuffI18n.T): Promise<Read> {
  const content = await text(file)
  return content === undefined ? undefined : tomlOf(content, t)
}

export const isDir = async (dir: string): Promise<boolean> =>
  (await stat(dir).catch(() => undefined))?.isDirectory() ?? false
export const isFile = async (file: string): Promise<boolean> =>
  (await stat(file).catch(() => undefined))?.isFile() ?? false

/** Файлы с расширением `ext` под каталогом, относительными путями; `nested` — и в подкаталогах. */
export async function filesUnder(dir: string, ext: string, nested: boolean): Promise<string[]> {
  const out: string[] = []
  const walk = async (current: string, prefix: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".")) continue
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory() && nested) await walk(path.join(current, entry.name), relative)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(ext)) out.push(relative)
    }
  }
  await walk(dir, "")
  return out
}

/**
 * Главный каталог проекта, как его видит Buff Code (`Project.resolve`): у git — каталог основного
 * рабочего дерева (у дополнительного — его основное), иначе сама папка; ссылки раскрыты. Папки нет —
 * ничего. Без запуска git: по файлам `.git`.
 */
export async function canonicalOf(directory: string): Promise<string | undefined> {
  const real = await realpath(directory).catch(() => undefined)
  if (!real || !(await isDir(real))) return undefined
  for (let current = real; ; current = path.dirname(current)) {
    const dotGit = path.join(current, ".git")
    const info = await stat(dotGit).catch(() => undefined)
    if (info?.isDirectory()) return current
    if (info?.isFile()) {
      const pointer = /^gitdir:\s*(.+)\s*$/m.exec((await text(dotGit)) ?? "")?.[1]
      if (!pointer) return current
      const gitDir = path.resolve(current, pointer)
      const common = (await text(path.join(gitDir, "commondir")))?.trim()
      const commonDir = common ? path.resolve(gitDir, common) : undefined
      return commonDir && path.basename(commonDir) === ".git"
        ? ((await realpath(path.dirname(commonDir)).catch(() => undefined)) ?? current)
        : current
    }
    if (path.dirname(current) === current) return real
  }
}

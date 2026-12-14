// Buff (#1138): где Claude Code и Codex держат свои файлы на этой машине. Claude Code — каталог
// `~/.claude` и рядом файл `~/.claude.json`; `CLAUDE_CONFIG_DIR` переносит оба. Codex — `~/.codex`
// или `CODEX_HOME`. Пути Windows (`C:\Users\…`) понимаются так же, как пути Linux и macOS. Pure.
import path from "node:path"

export interface Homes {
  /** Дом человека. */
  readonly home: string
  readonly claude: string
  readonly claudeJson: string
  readonly codex: string
}

/** Путь в стиле Windows: с буквой диска или с обратной косой чертой. */
export const isWindowsPath = (value: string): boolean => /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\")

/** Модуль путей для такого пути: Windows-путь разбирается по правилам Windows на любой машине. */
export const pathsOf = (value: string): path.PlatformPath => (isWindowsPath(value) ? path.win32 : path.posix)

export function homes(env: Readonly<Record<string, string | undefined>>, home: string): Homes {
  const p = pathsOf(home)
  const claudeDir = env.CLAUDE_CONFIG_DIR?.trim()
  const codexDir = env.CODEX_HOME?.trim()
  return {
    home,
    claude: claudeDir || p.join(home, ".claude"),
    claudeJson: claudeDir ? pathsOf(claudeDir).join(claudeDir, ".claude.json") : p.join(home, ".claude.json"),
    codex: codexDir || p.join(home, ".codex"),
  }
}

/** Путь для человека: в доме — с `~`. */
export function shortPath(home: string, value: string): string {
  const p = pathsOf(value)
  const sep = p === path.win32 ? "\\" : "/"
  const same = p === path.win32 ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase() : Object.is
  if (same(value, home)) return "~"
  const prefix = home.endsWith(sep) ? home : home + sep
  return value.length > prefix.length && same(value.slice(0, prefix.length), prefix)
    ? `~${sep}${value.slice(prefix.length)}`
    : value
}

/** Самое длинное имя каталога проекта у Claude Code; длиннее — обрезается и получает отпечаток. */
export const SANITIZED_MAX = 200

/** Имя каталога проекта в `~/.claude/projects`: всё, кроме латиницы и цифр, — дефис. */
export const sanitize = (value: string): string => value.replace(/[^a-zA-Z0-9]/g, "-")

/**
 * Каталоги `~/.claude/projects`, которые могут принадлежать пути: имя совпало, а у длинного пути —
 * совпали первые 200 знаков и дальше идёт отпечаток (его способ счёта у Claude Code не наш, так
 * что кандидатов может быть больше одного — их разбирают по `cwd` записей).
 */
export function projectDirCandidates(names: readonly string[], value: string): string[] {
  const full = sanitize(value)
  if (full.length <= SANITIZED_MAX) return names.filter((name) => name === full)
  const prefix = `${full.slice(0, SANITIZED_MAX)}-`
  return names.filter((name) => name.startsWith(prefix))
}

/** Один и тот же путь: на Windows без различия регистра и косой черты. */
export function samePath(a: string, b: string): boolean {
  if (isWindowsPath(a) || isWindowsPath(b))
    return (
      path.win32.normalize(a).toLowerCase().replace(/\\$/, "") ===
      path.win32.normalize(b).toLowerCase().replace(/\\$/, "")
    )
  return path.posix.normalize(a).replace(/\/$/, "") === path.posix.normalize(b).replace(/\/$/, "")
}

/** Answers of a folder outside git are kept by its real path (Windows: without case). */
export const folderID = (real: string): string =>
  `folder:${isWindowsPath(real) ? path.win32.normalize(real).toLowerCase() : path.posix.normalize(real)}`

/** Последняя часть пути — имя проекта для человека. */
export const baseName = (value: string): string => pathsOf(value).basename(value) || value

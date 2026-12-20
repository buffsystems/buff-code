// Строки PATH, которые скрипт установки дописывает в профиль оболочки, — для `buff uninstall`.
// Buff (#1176): свой скрипт (`buff/install`) пишет «# Buff Code» и каталог установки (~/.buff/bin);
// строки установки апстрима («# opencode», ~/.opencode/bin) убираются, как и прежде.

import path from "node:path"

const COMMENTS: ReadonlySet<string> = new Set(["# Buff Code", "# opencode"])
// Что скрипт установки Buff кладёт рядом с бинарём: ripgrep, git и плагины сборки.
const COMPANION = /^buff-(?:rg(?:\.exe)?|git|plugins)$/

/** Что из каталога установки поставил скрипт рядом с программой (#1179): убирается вместе с ней. */
export function companions(entries: ReadonlyArray<string>) {
  return entries.filter((name) => COMPANION.test(name))
}

/**
 * Чем человеку убрать саму программу там, где она не может удалить себя (#1179): на Windows
 * работающий файл занят. Команда — для оболочки этой системы.
 */
export function removeCommand(file: string, platform: NodeJS.Platform) {
  if (platform === "win32") return `del "${file}"`
  return `rm '${file.replaceAll("'", "'\\''")}'`
}

/**
 * Каталоги, которые после удаления программы стоит убрать, если они пусты (#1179): сам каталог
 * установки и его родитель, когда это «.buff» из скрипта установки (~/.buff/bin). По порядку.
 */
export function emptyAfter(bin: string): string[] {
  const parent = path.dirname(bin)
  return path.basename(bin) === "bin" && path.basename(parent) === ".buff" ? [bin, parent] : [bin]
}

/** В каталоге есть чужая программа — его строка PATH ещё нужна. */
export function sharedBin(entries: ReadonlyArray<string>, binary: string) {
  return entries.some((name) => name !== binary && !COMPANION.test(name))
}

export function cleanShellConfig(content: string, bin: string) {
  const lines = content.split("\n")
  const entry = (line: string) =>
    /^(?:export PATH=|fish_add_path\s)/.test(line.trim()) &&
    [bin, ".buff/bin", ".opencode/bin"].some((directory) => line.includes(directory))
  return lines
    .filter((line, index) => !entry(line) && !(COMMENTS.has(line.trim()) && entry(lines[index + 1] ?? "")))
    .join("\n")
}

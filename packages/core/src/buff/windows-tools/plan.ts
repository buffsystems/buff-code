export * as WindowsToolsPlan from "./plan.js"

import path from "path"

/**
 * Инструменты командной строки для Windows (#1135). На чистой Windows у модели нет ни bash с
 * привычными утилитами, ни Python — команды «как в Linux» падают в PowerShell. Buff Code при
 * первом запуске скачивает свой набор (три части, у каждой свой архив выпуска) в свою папку
 * данных и отдаёт его только запускаемым им командам: PATH и реестр системы не трогаются.
 * Своё у человека — главнее: его Git Bash, его Python, его jq и zip. Что у него уже есть,
 * не качается.
 *
 * Здесь — чистые решения: что нужно, где лежит, что добавить в PATH команды.
 */

export const COMPONENTS = ["git", "python", "utils"] as const
export type Component = (typeof COMPONENTS)[number]

/** Архив части в выпуске: имя файла, сумма, размер — вшиваются в бинарь сборкой Windows. */
export type Pin = { readonly file: string; readonly sha256: string; readonly size: number }
export type Pins = {
  /** Адрес каталога выпуска на витрине: `<site>/downloads/<версия>`. */
  readonly base: string
  readonly components: Readonly<Record<Component, Pin>>
}

/** Что у человека уже есть — найдено по PATH (и Git Bash — рядом с его git). */
export type Found = {
  readonly gitbash?: string
  readonly python?: string
  readonly python3?: string
  readonly jq?: string
  readonly zip?: string
}

/** Готовые части: каталог каждой распакованной. */
export type Installed = Partial<Record<Component, string>>

const DIRECTORY = "windows-tools"
const MARKER = ".buff-windows-tools.json"

/** Программы внутри распакованной части. */
export const EXECUTABLES = {
  git: { bash: "bin/bash.exe", git: "cmd/git.exe", unzip: "usr/bin/unzip.exe" },
  python: { python: "python.exe", python3: "python3.exe" },
  utils: { jq: "jq.exe", zip: "zip.exe" },
} as const

declare const BUFF_WINDOWS_TOOLS: string | undefined

/** Вшитые сборкой архивы; нет (не Windows, запуск из исходников) — набор выключен. */
export function pins(
  text: string | undefined = typeof BUFF_WINDOWS_TOOLS === "string" ? BUFF_WINDOWS_TOOLS : undefined,
) {
  if (!text) return undefined
  const value = JSON.parse(text) as Pins
  return value.base && COMPONENTS.every((name) => value.components?.[name]?.sha256) ? value : undefined
}

export function root(data: string) {
  return path.join(data, DIRECTORY)
}

/** Каталог части назван по сумме архива: новая версия ложится рядом, старую держат идущие команды. */
export function directory(rootDir: string, component: Component, pin: Pin) {
  return path.join(rootDir, `${component}-${pin.sha256.slice(0, 12)}`)
}

export function marker(dir: string) {
  return path.join(dir, MARKER)
}

/** Адрес архива: витрина (обычно отправит на GitHub), затем наш реестр — GitHub в сетях компаний часто закрыт. */
export function urls(pins: Pins, pin: Pin) {
  const file = `${pins.base}/${encodeURIComponent(pin.file)}`
  return [file, `${file}?from=mirror`]
}

/**
 * Заглушка Microsoft Store: `python.exe` и `python3.exe` из WindowsApps стоят в PATH чистой
 * Windows и вместо Python предлагают магазин. Это не Python человека.
 */
export function storeStub(file: string) {
  return /[\\/]microsoft[\\/]windowsapps[\\/]/i.test(file)
}

/** Первое найденное по PATH — то, что запустит команда; заглушка магазина — «нет». */
export function real(file: string | undefined) {
  return file && !storeStub(file) ? file : undefined
}

/** Какие части нужны: только то, чего у человека нет. */
export function needed(found: Found): Component[] {
  return COMPONENTS.filter((component) => {
    if (component === "git") return !found.gitbash
    if (component === "python") return !found.python
    return !found.jq || !found.zip
  })
}

/** Какие из готовых частей идут в дело сейчас: своё человека, появившееся позже, главнее. */
export function used(found: Found, installed: Installed): Installed {
  const want = new Set(needed(found))
  return Object.fromEntries(Object.entries(installed).filter(([name]) => want.has(name as Component)))
}

/** bash для команд модели: Git Bash человека, иначе наш. */
export function bash(found: Found, installed: Installed) {
  if (found.gitbash) return found.gitbash
  if (installed.git) return path.join(installed.git, EXECUTABLES.git.bash)
}

/**
 * Каталоги, которые Buff Code добавляет в PATH своих команд. Python — в начало: иначе первой
 * найдётся заглушка магазина. Остальное — в конец: своё человека найдётся раньше.
 * `shims` — каталог с `python3` для Python человека, у которого `python3` — заглушка.
 */
export function pathEntries(found: Found, installed: Installed, shims?: string) {
  const parts = used(found, installed)
  const first = parts.python
    ? [parts.python, path.join(parts.python, "Scripts")]
    : found.python && !found.python3 && shims
      ? [shims]
      : []
  const last = [...(parts.git ? [path.join(parts.git, "cmd")] : []), ...(parts.utils ? [parts.utils] : [])]
  return { first, last }
}

/**
 * Окружение команды с нашими каталогами в PATH. В Windows имя переменной не зависит от регистра
 * («Path» у системы, «PATH» у программ): правится найденная, вторая не заводится.
 */
export function withPath(
  env: Readonly<Record<string, string | undefined>>,
  entries: { first: string[]; last: string[] },
) {
  if (entries.first.length === 0 && entries.last.length === 0) return { ...env }
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "Path"
  const current = (env[key] ?? "").split(";").filter(Boolean)
  const present = new Set(current.map((entry) => entry.toLowerCase()))
  const add = (list: string[]) => list.filter((entry) => !present.has(entry.toLowerCase()))
  return { ...env, [key]: [...add(entries.first), ...current, ...add(entries.last)].join(";") }
}

/**
 * Python в UTF-8: вывод команды Buff Code читает как UTF-8, а Python на Windows пишет в канал в
 * кодовой странице системы и на кириллице или эмодзи в английской Windows падает. Заданное
 * человеком не трогаем.
 */
export function withUtf8Python(env: Readonly<Record<string, string | undefined>>, found: Found, installed: Installed) {
  if (!available(found, installed).python) return env
  if (Object.keys(env).some((name) => name.toUpperCase() === "PYTHONUTF8")) return env
  return { ...env, PYTHONUTF8: "1" }
}

/** Что из привычного модели доступно командам: для честного описания инструмента. */
export function available(found: Found, installed: Installed) {
  const parts = used(found, installed)
  const python = !!(found.python || parts.python)
  return {
    bash: bash(found, installed) !== undefined,
    git: !!(found.gitbash || parts.git),
    python,
    jq: !!(found.jq || parts.utils),
    zip: !!(found.zip || parts.utils),
    unzip: !!(found.gitbash || parts.git),
  }
}

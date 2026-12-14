export * as InstructionFiles from "./files.js"

import { Glob } from "@opencode/util/glob"
import { dirname, join, resolve } from "path"

/**
 * Buff (#1137): файлы инструкций — какие читаются, в каком порядке и как готовится их содержимое.
 * Здесь только правила; диск читает тот, кто их применяет.
 *
 * Имена. Наши: `AGENTS.md` и `.buff/AGENTS.md` (проект, в репозитории), `AGENTS.local.md` (личный,
 * не в репозитории). Имена другого клиента — для совместимости: `CLAUDE.md`, `.claude/CLAUDE.md`,
 * `CLAUDE.local.md`. Как они читаются, решает `compat`:
 *   - `fallback` (по умолчанию) — только там, где нет ни одного нашего файла в рабочем каталоге и выше;
 *   - `both` — рядом с нашими, наши раньше;
 *   - `none` — никогда.
 * Файлы пользователя (для всех проектов) судятся отдельно от файлов проекта.
 *
 * Порядок: файлы пользователя, затем каталоги сверху вниз до рабочего; в каталоге — файлы проекта,
 * за ними личные. Позже — значит ближе к работе и читается последним.
 */
export type Scope = "global" | "project" | "local"
export type Compat = "fallback" | "both" | "none"

export interface Candidate {
  readonly path: string
  readonly scope: Scope
  /** Имя другого клиента. */
  readonly compat?: true
}

const PROJECT = ["AGENTS.md", join(".buff", "AGENTS.md")]
const PROJECT_COMPAT = ["CLAUDE.md", join(".claude", "CLAUDE.md")]
const LOCAL = "AGENTS.local.md"
const LOCAL_COMPAT = "CLAUDE.local.md"

/** Имена файлов инструкций в каталоге — все, какие бывают. */
export const NAMES = [...PROJECT, ...PROJECT_COMPAT, LOCAL, LOCAL_COMPAT]

/** Файлы инструкций одного каталога, по порядку чтения. */
export const inDirectory = (directory: string): Candidate[] => [
  ...PROJECT.map((name) => ({ path: join(directory, name), scope: "project" as const })),
  ...PROJECT_COMPAT.map((name) => ({ path: join(directory, name), scope: "project" as const, compat: true as const })),
  { path: join(directory, LOCAL), scope: "local" },
  { path: join(directory, LOCAL_COMPAT), scope: "local", compat: true },
]

/** Каталоги от верхнего (`stop`) вниз до рабочего (`start`). */
export function chain(start: string, stop: string): string[] {
  const up: string[] = []
  for (let at = start; ; at = dirname(at)) {
    up.push(at)
    if (at === stop || dirname(at) === at) break
  }
  return up.reverse()
}

const COMPAT_GLOBAL = /[\\/]\.claude[\\/]CLAUDE\.md$/

/** Все места, где может лежать файл инструкций для старта чата, по порядку чтения. */
export const startup = (input: { readonly global: readonly string[]; readonly directories: readonly string[] }) => [
  ...input.global.map(
    (path): Candidate => ({ path, scope: "global", ...(COMPAT_GLOBAL.test(path) ? { compat: true as const } : {}) }),
  ),
  ...input.directories.flatMap(inDirectory),
]

/** Какие из мест читаются: что существует и что разрешает `compat`. Порядок сохраняется. */
export function select(candidates: readonly Candidate[], exists: ReadonlySet<string>, compat: Compat): Candidate[] {
  const present = candidates.filter((item) => exists.has(item.path))
  if (compat === "both") return present
  // Наш файл пользователя прячет его же файл другого клиента; наш файл проекта — файлы проекта.
  const ours = (global: boolean) => present.some((item) => !item.compat && (item.scope === "global") === global)
  return present.filter((item) => !item.compat || (compat === "fallback" && !ours(item.scope === "global")))
}

/** Одно и то же содержимое — один раз: ссылка на уже загруженный файл и файл-двойник пропускаются. */
export function unique<A extends { readonly real: string; readonly content: string }>(files: readonly A[]): A[] {
  const seen = { real: new Set<string>(), content: new Set<string>() }
  return files.filter((file) => {
    if (seen.real.has(file.real) || (file.content.trim() && seen.content.has(file.content))) return false
    seen.real.add(file.real)
    seen.content.add(file.content)
    return true
  })
}

const FENCE = /^ {0,3}(```|~~~)/

/**
 * Содержимое без блочных HTML-комментариев: комментарий, с которого начинается строка, — заметка
 * для людей, модели он не нужен. Внутри блока кода и посреди строки текста комментарий остаётся.
 */
export function stripComments(text: string): string {
  if (!text.includes("<!--")) return text
  const out: string[] = []
  let fence: string | undefined
  let inside = false
  for (const line of text.split("\n")) {
    if (inside) {
      const end = line.indexOf("-->")
      if (end === -1) continue
      inside = false
      const rest = line.slice(end + 3).trim()
      if (rest) out.push(rest)
      continue
    }
    const mark = FENCE.exec(line)?.[1]
    if (mark && (fence === undefined || fence === mark)) fence = fence === undefined ? mark : undefined
    if (fence === undefined && !mark && /^ {0,3}<!--/.test(line)) {
      const end = line.indexOf("-->")
      if (end === -1) inside = true
      else {
        const rest = line.slice(end + 3).trim()
        if (rest) out.push(rest)
      }
      continue
    }
    out.push(line)
  }
  const stripped = out.join("\n")
  return text.endsWith("\n") && stripped && !stripped.endsWith("\n") ? `${stripped}\n` : stripped
}

/** Исключения из настроек: шаблон сверяется с полным путём файла или с тем, куда ведёт ссылка. */
export const excluder = (patterns: readonly string[]) => (path: string, real?: string) =>
  patterns.some(
    (pattern) => Glob.match(pattern, path) || (real !== undefined && real !== path && Glob.match(pattern, real)),
  )

export interface Limits {
  /** Файл больше — пропускается с предупреждением. */
  readonly maxFileBytes: number
  /** Инструкции старта чата больше в сумме — предупреждение. */
  readonly startupWarnChars: number
  /** Файл, загруженный по ходу работы, обрезается до стольких знаков. */
  readonly onDemandMaxChars: number
  /** Насколько глубоко идут импорты `@путь`. */
  readonly importDepth: number
  /** Бюджет правила на раскрытие фигурных скобок в `paths`: сколько шаблонов и сколько байт. */
  readonly rulesMaxExpandedPatterns: number
  readonly rulesMaxExpandedBytes: number
}

/** Настройки чтения файлов инструкций, как их задаёт раздел `instruction_files` конфигурации. */
export interface Settings {
  readonly compat: Compat
  readonly exclude: readonly string[]
  readonly limits: Limits
  readonly extraDirectories: boolean
  /** Чьи файлы инструкций читаются: пользователя, проекта, личные в проекте. По умолчанию — все. */
  readonly sources: Sources
}

/** Источники файлов инструкций и их имена в настройках. */
export type Source = "user" | "project" | "local"
export type Sources = { readonly [source in Source]: boolean }
const SOURCE_OF = { global: "user", project: "project", local: "local" } as const satisfies Record<Scope, Source>
/** Читаются ли файлы этого вида при этих настройках. */
export const allowed = (settings: Pick<Settings, "sources">, scope: Scope) => settings.sources[SOURCE_OF[scope]]

/**
 * Переменная окружения: какие источники читать — `user,project,local` через запятую или `none`;
 * главнее конфигурации (`instruction_files.sources`). Память этим не выключается.
 */
export const SOURCES_ENV = "BUFF_INSTRUCTION_SOURCES"
const sourcesOf = (list: readonly string[]): Sources => ({
  user: list.includes("user"),
  project: list.includes("project"),
  local: list.includes("local"),
})
const sourcesFromEnv = (value: string | undefined): Sources | undefined => {
  const names = (value ?? "").split(",").map((name) => name.trim().toLowerCase())
  if (names.includes("none")) return sourcesOf([])
  const known = names.filter((name) => name === "user" || name === "project" || name === "local")
  return known.length > 0 ? sourcesOf(known) : undefined
}

type Section = {
  readonly compat?: Compat | undefined
  readonly exclude?: readonly string[] | undefined
  readonly max_file_bytes?: number | undefined
  readonly startup_warn_chars?: number | undefined
  readonly on_demand_max_chars?: number | undefined
  readonly extra_directories?: boolean | undefined
  readonly import_depth?: number | undefined
  readonly rules_max_expanded_patterns?: number | undefined
  readonly rules_max_expanded_bytes?: number | undefined
  readonly sources?: readonly Source[] | undefined
}

/** Переменная окружения: `1` — читать файлы инструкций и из дополнительных каталогов проекта. */
export const EXTRA_ENV = "BUFF_EXTRA_DIRECTORIES_INSTRUCTIONS"

/**
 * Настройки из разделов конфигурации по порядку: поздний главнее, а списки исключений
 * складываются со всех уровней.
 */
/** Ключи пределов машины (BUFF_CLOUD_LIMITS): оператор облака задаёт их в панели, и они главнее конфигурации. */
export const MACHINE_KEYS = {
  maxFileBytes: "instructionFileMaxBytes",
  startupWarnChars: "instructionStartupWarnChars",
  onDemandMaxChars: "instructionOnDemandMaxChars",
  importDepth: "instructionImportDepth",
  rulesMaxExpandedPatterns: "instructionRulesMaxExpandedPatterns",
  rulesMaxExpandedBytes: "instructionRulesMaxExpandedBytes",
} as const satisfies Record<keyof Limits, string>

export const CONFIG_KEYS = {
  maxFileBytes: "max_file_bytes",
  startupWarnChars: "startup_warn_chars",
  onDemandMaxChars: "on_demand_max_chars",
  importDepth: "import_depth",
  rulesMaxExpandedPatterns: "rules_max_expanded_patterns",
  rulesMaxExpandedBytes: "rules_max_expanded_bytes",
} as const satisfies Record<keyof Limits, keyof Section>

const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined

/**
 * Настройки этого запуска. `sections` — разделы `instruction_files` по порядку (поздний главнее,
 * исключения складываются); `machine` — пределы от оператора машины, они главнее конфигурации.
 */
export function settings(
  sections: readonly (Section | undefined)[],
  env?: string,
  machine: Readonly<Record<string, unknown>> = {},
  sourcesEnv?: string,
): Settings {
  const last = <K extends keyof Section>(key: K) =>
    sections.map((section) => section?.[key]).findLast((value) => value !== undefined)
  const limit = (name: keyof Limits) =>
    positive(machine[MACHINE_KEYS[name]]) ?? last(CONFIG_KEYS[name]) ?? DEFAULTS[name]
  return {
    compat: last("compat") ?? "fallback",
    exclude: [...new Set(sections.flatMap((section) => section?.exclude ?? []))],
    limits: {
      maxFileBytes: limit("maxFileBytes"),
      startupWarnChars: limit("startupWarnChars"),
      onDemandMaxChars: limit("onDemandMaxChars"),
      importDepth: limit("importDepth"),
      rulesMaxExpandedPatterns: limit("rulesMaxExpandedPatterns"),
      rulesMaxExpandedBytes: limit("rulesMaxExpandedBytes"),
    },
    extraDirectories: env === "1" || env === "true" || (last("extra_directories") ?? false),
    sources: sourcesFromEnv(sourcesEnv) ?? sourcesOf(last("sources") ?? ["user", "project", "local"]),
  }
}

export const DEFAULTS: Limits = {
  maxFileBytes: 4 * 1024 * 1024,
  startupWarnChars: 40_000,
  onDemandMaxChars: 40_000,
  importDepth: 4,
  rulesMaxExpandedPatterns: 1000,
  rulesMaxExpandedBytes: 4 * 1024 * 1024,
}

export type Warning =
  | { readonly kind: "too-large"; readonly path: string; readonly bytes: number; readonly limit: number }
  | { readonly kind: "startup-size"; readonly chars: number; readonly limit: number }
  /** Ссылка ведёт за пределы проекта — файл по ней не прочитан. */
  | { readonly kind: "outside-link"; readonly path: string; readonly target: string }

export function startupWarning(
  files: readonly { readonly content: string }[],
  limits: Pick<Limits, "startupWarnChars">,
): Warning | undefined {
  const chars = files.reduce((sum, file) => sum + file.content.length, 0)
  return chars > limits.startupWarnChars ? { kind: "startup-size", chars, limit: limits.startupWarnChars } : undefined
}

/** Файл, загруженный по ходу работы: целиком или началом — до предела, по границе строки, если она близко. */
export function onDemand(_path: string, content: string, limits: Pick<Limits, "onDemandMaxChars">) {
  if (content.length <= limits.onDemandMaxChars) return { content, cut: false }
  const head = content.slice(0, limits.onDemandMaxChars)
  const line = head.lastIndexOf("\n")
  return { content: line >= limits.onDemandMaxChars / 2 ? head.slice(0, line + 1) : head, cut: true }
}

/** Сетевой путь: по ссылке туда не ходим — само обращение связывается с чужой машиной. */
export const networkPath = (target: string) =>
  (/^(\/\/|\\\\)/.test(target) && !/^\\\\wsl\$/i.test(target)) || /^\/(net|Network)\//.test(target)

export * as InstructionExtras from "./extras.js"

import { join, relative, sep } from "path"
import { Glob } from "@opencode/util/glob"
import { InstructionFiles } from "./files.js"
import { InstructionImports } from "./imports.js"
import { InstructionRead } from "./read.js"
import { InstructionRules } from "./rules.js"

/**
 * Buff (#1137): что приходит вместе с файлами инструкций — подключённые ими файлы (`@путь`) и
 * правила из каталогов правил. Здесь диск; сами правила разбора — в imports.ts и rules.ts.
 */
export interface Loaded {
  readonly path: string
  readonly real: string
  readonly content: string
  readonly scope: InstructionFiles.Scope
  /** Как файл сюда попал, если не сам по себе: подключён другим файлом или он правило. */
  readonly origin?: "import" | "rule"
  /** Кто подключил (для `import`). */
  readonly from?: string
}

const inside = (directory: string, path: string) => path === directory || path.startsWith(directory + sep)

export interface ImportContext {
  readonly settings: InstructionFiles.Settings
  readonly home: string
  /** Корень проекта: файл вне его — внешний. */
  readonly project: string
  /** Человек разрешил проекту внешние файлы. */
  readonly approved: boolean
}

/**
 * Файлы и за каждым — то, что он подключил. Файлы самого пользователя подключают что угодно: он
 * написал их сам. Файлам проекта внешнее нужно разрешить; `external` — внешние файлы, что встретились
 * (без разрешения они не прочитаны).
 */
export async function withImports(files: readonly Loaded[], context: ImportContext) {
  const external: string[] = []
  const result: Loaded[] = []
  for (const file of files) {
    result.push(file)
    const trusted = file.scope === "global"
    const expanded = await InstructionImports.expand(file, {
      home: context.home,
      depth: context.settings.limits.importDepth,
      external: (path) => !trusted && !inside(context.project, path),
      approved: context.approved,
      read: async (path) => {
        const read = await InstructionRead.read(path, {
          ...(trusted || context.approved ? {} : { within: [context.project] }),
          excluded: InstructionFiles.excluder(context.settings.exclude),
          maxFileBytes: context.settings.limits.maxFileBytes,
        })
        return InstructionRead.isRead(read) ? read : undefined
      },
    })
    result.push(...expanded.files.map((item) => ({ ...item, scope: file.scope, origin: "import" as const })))
    external.push(...expanded.external.filter((path) => !external.includes(path)))
  }
  return { files: result, external }
}

/** Правило с `paths`: загружается, когда агент касается подходящего файла. */
export interface Conditional {
  readonly path: string
  readonly paths: readonly string[]
  readonly scope: "global" | "project"
}

export interface RuleContext {
  readonly settings: InstructionFiles.Settings
  /** Каталог настроек пользователя и его дом. */
  readonly config: string | undefined
  readonly home: string
  /** Корень проекта; не задан — правил проекта нет. */
  readonly project: string | undefined
}

const scan = (directory: string) =>
  Glob.scan("**/*.md", { cwd: directory, absolute: true, dot: true })
    .then((found) => found.sort())
    .catch(() => [] as string[])

/** Каталоги правил: наш, а чужого клиента — по правилу совместимости (как имена файлов). */
async function directories(ours: string, theirs: string, compat: InstructionFiles.Compat) {
  const own = await scan(ours)
  if (compat === "none" || (compat === "fallback" && own.length > 0)) return own
  return [...own, ...(await scan(theirs))]
}

/** Все каталоги правил, которые здесь читаются, — за ними следит наблюдатель. */
export function ruleDirectories(context: Pick<RuleContext, "config" | "home" | "project">): string[] {
  return [
    ...(context.config ? [join(context.config, "rules"), join(context.home, ".claude", "rules")] : []),
    ...(context.project ? [join(context.project, ".buff", "rules"), join(context.project, ".claude", "rules")] : []),
  ]
}

/**
 * Правила: пользователя, затем проекта. Без `paths` — файлы начала чата; с `paths` — ждут своего
 * файла. Шапка правила модели не идёт.
 */
export async function rules(context: RuleContext) {
  const compat = context.settings.compat
  const user = context.config
    ? await directories(join(context.config, "rules"), join(context.home, ".claude", "rules"), compat)
    : []
  const project = context.project
    ? await directories(join(context.project, ".buff", "rules"), join(context.project, ".claude", "rules"), compat)
    : []
  const startup: Loaded[] = []
  const conditional: Conditional[] = []
  const skipped: InstructionRead.Result[] = []
  const all = [
    ...user.map((path) => ({ path, scope: "global" as const })),
    ...project.map((path) => ({ path, scope: "project" as const })),
  ]
  for (const rule of all) {
    const read = await InstructionRead.read(rule.path, {
      ...(rule.scope === "project" && context.project ? { within: [context.project] } : {}),
      excluded: InstructionFiles.excluder(context.settings.exclude),
      maxFileBytes: context.settings.limits.maxFileBytes,
    })
    if (!InstructionRead.isRead(read)) {
      skipped.push(read)
      continue
    }
    const parsed = InstructionRules.parse(read.content)
    if (parsed.paths) conditional.push({ path: rule.path, paths: parsed.paths, scope: rule.scope })
    else startup.push({ path: rule.path, real: read.real, content: parsed.content, scope: rule.scope, origin: "rule" })
  }
  return { startup, conditional, skipped }
}

/** Правила с `paths`, под которые подходит файл `path` (пути шаблонов — от корня проекта). */
export function matching(
  conditional: readonly Conditional[],
  path: string,
  project: string,
  limits: InstructionFiles.Limits,
): string[] {
  if (!inside(project, path)) return []
  const target = relative(project, path).split(sep).join("/")
  return conditional.filter((rule) => InstructionRules.matcher(rule.paths, limits)(target)).map((rule) => rule.path)
}

/** Файл, который пришёл не сам: подключён другим (`from`) или правило (`paths` — ждёт этих файлов). */
export interface Brought {
  readonly path: string
  readonly kind: "import" | "rule"
  readonly scope: "global" | "project"
  readonly from?: string
  readonly paths?: readonly string[]
}

export function brought(files: readonly Loaded[], conditional: readonly Conditional[]): Brought[] {
  return [
    ...files.flatMap((file): Brought[] =>
      file.origin
        ? [
            {
              path: file.path,
              kind: file.origin,
              scope: file.scope === "global" ? "global" : "project",
              ...(file.from ? { from: file.from } : {}),
            },
          ]
        : [],
    ),
    ...conditional.map((rule): Brought => ({ path: rule.path, kind: "rule", scope: rule.scope, paths: rule.paths })),
  ]
}

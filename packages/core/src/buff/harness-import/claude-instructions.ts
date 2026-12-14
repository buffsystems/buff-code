// Buff (#1138): инструкции Claude Code в проекте. Buff Code читает CLAUDE.md, .claude/CLAUDE.md и
// CLAUDE.local.md на месте, но только когда рядом нет его файла (compat `fallback`): AGENTS.md в папке
// или выше прячет их, и написанное в них молча теряется. Такой файл предлагается подключить импортом
// `@…` в свой файл Buff Code той же папки (.buff/AGENTS.md, личный — в AGENTS.local.md); AGENTS.md и
// CLAUDE.md не меняются. Читаемые и уже подключённые — «уже работает» с путями.
import { lstat, readdir, realpath } from "node:fs/promises"
import path from "node:path"
import { itemKey } from "@opencode/schema/buff-harness-import"
import { InstructionFiles } from "../../instructions/files.js"
import { InstructionImports } from "../../instructions/imports.js"
import type { Entry, Env } from "./model.js"
import { text } from "./read.js"

/**
 * Не папки проекта, а скачанное и собранное: зависимости, кэши, окружения. В них тысячи папок, а их
 * CLAUDE.md — чужих пакетов, не человека. Виртуальное окружение Python узнаётся по pyvenv.cfg.
 */
const SKIP = new Set([
  ".git",
  "node_modules",
  "bower_components",
  "__pycache__",
  "site-packages",
  ".tox",
  ".nox",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".gradle",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".terraform",
  "Pods",
  "DerivedData",
  "vendor",
])
const isEnv = (dir: string) =>
  lstat(path.join(dir, "pyvenv.cfg")).then(
    () => true,
    () => false,
  )
const ONE_LEVEL = new Set(InstructionFiles.NAMES.filter((name) => !name.includes(path.sep)))

/** Файлы инструкций проекта по диску; ссылки на папки не открываются — петли нет. */
async function walk(root: string, rel: string, out: string[]): Promise<void> {
  for (const item of await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => [])) {
    const at = rel ? path.join(rel, item.name) : item.name
    // Рабочие деревья Claude Code — копии проекта, не его папки.
    if (item.isDirectory() && !SKIP.has(item.name) && at !== path.join(".claude", "worktrees")) {
      if (!(await isEnv(path.join(root, at)))) await walk(root, at, out)
    } else if (item.isFile() && ONE_LEVEL.has(item.name)) out.push(at)
  }
}

/** Все файлы инструкций проекта, абсолютными путями. */
async function instructionFiles(root: string): Promise<ReadonlySet<string>> {
  const rels: string[] = []
  await walk(root, "", rels)
  return new Set(rels.map((rel) => path.join(root, rel)))
}

/** Папка файла инструкций: у `.claude/CLAUDE.md` и `.buff/AGENTS.md` — та, где лежит их каталог. */
const home = (file: string) => {
  const dir = path.dirname(file)
  return [".claude", ".buff"].includes(path.basename(dir)) ? path.dirname(dir) : dir
}

/** Свой файл Buff Code для папки: в репозиторий — .buff/AGENTS.md, личный — AGENTS.local.md. */
const ownFile = (dir: string, scope: InstructionFiles.Scope) =>
  scope === "local" ? path.join(dir, "AGENTS.local.md") : path.join(dir, ".buff", "AGENTS.md")

/** Строка импорта из `from` на `file`: относительный путь, пробелы экранированы. */
const importLine = (from: string, file: string) =>
  `@${path.relative(path.dirname(from), file).split(path.sep).join("/").replaceAll(" ", "\\ ")}`

/** Написанное в `file` уже читается: свой файл с тем же текстом, тот же файл или его импорт. */
async function covered(file: string, ours: readonly string[], userHome: string): Promise<boolean> {
  const real = await realpath(file).catch(() => file)
  const content = (await text(file)) ?? ""
  for (const own of ours) {
    if ((await realpath(own).catch(() => own)) === real) return true
    const theirs = (await text(own)) ?? ""
    if (theirs === content || InstructionImports.references(theirs, own, userHome).includes(file)) return true
  }
  return false
}

export interface ClaudeInstructions {
  /** Спрятаны своими файлами Buff Code: предложить подключить. */
  hidden: Entry[]
  /** Читаются как есть: показать в «уже работает». */
  works: Entry[]
}

export async function claudeInstructionEntries(env: Env, root: string): Promise<ClaudeInstructions> {
  const exists = await instructionFiles(root)
  const label = (file: string) => path.relative(root, file).split(path.sep).join("/")
  const dirs = [...new Set([root, ...[...exists].map(home)])].sort((a, b) =>
    a === root ? -1 : b === root ? 1 : a.localeCompare(b),
  )
  const atStart = InstructionFiles.inDirectory(root)
  // Свой файл в корне — и файлы другого клиента ниже не читаются (как при подгрузке по ходу работы).
  const oursAtStart = atStart.some((item) => !item.compat && exists.has(item.path))
  const out: ClaudeInstructions = { hidden: [], works: [] }
  for (const dir of dirs) {
    const nested = dir !== root
    const places = nested ? InstructionFiles.chain(dir, root).slice(1).flatMap(InstructionFiles.inDirectory) : atStart
    const read = new Set(
      InstructionFiles.select(places, exists, "fallback")
        .filter((item) => !nested || !item.compat || !oursAtStart)
        .map((item) => item.path),
    )
    const ours = [...(nested ? atStart : []), ...places].filter((item) => !item.compat && exists.has(item.path))
    for (const item of InstructionFiles.inDirectory(dir).filter((one) => one.compat && exists.has(one.path))) {
      const name = label(item.path)
      const shownWorks = () =>
        out.works.push({
          key: itemKey("works", { source: "claude", name }),
          name,
          source: "claude",
          ...(nested ? { detail: env.t("read when work reaches this folder") } : {}),
        })
      if (
        read.has(item.path) ||
        (await covered(
          item.path,
          ours.map((one) => one.path),
          env.homes.home,
        ))
      ) {
        shownWorks()
        continue
      }
      const file = ownFile(dir, item.scope)
      out.hidden.push({
        key: itemKey("claudeInstructions", { source: "claude", name }),
        name,
        source: "claude",
        detail: label(file),
        origin: item.path,
        action: { do: "import", file, target: item.path, line: importLine(file, item.path) },
      })
    }
  }
  return out
}

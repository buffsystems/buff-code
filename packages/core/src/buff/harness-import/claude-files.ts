// Buff (#1138): остальное из .claude/ проекта — в .buffcode/ с той же структурой: папки с их
// файлами, права файлов, ссылки внутри проекта. Своё у Buff Code (команды, агенты, навыки, правила,
// инструкции, память агентов) и личное Claude Code (рабочие деревья) здесь не показываются; настройки
// Claude Code и ссылки за пределы проекта показываются «не переносится» с причиной; игнорируемое
// git проекта — не показывается и не попадает в репозиторий. Что уже есть в .buffcode/ — «уже есть».
import { chmod, lstat, mkdir, readFile, readdir, readlink, realpath, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { itemKey } from "@opencode/schema/buff-harness-import"
import * as Git from "./git.js"
import type { Entry, Env } from "./model.js"

const KIND = "claudeFiles"
/** Переносится иначе или личное Claude Code (рабочие деревья, замок его запланированных задач). */
const ELSEWHERE = new Set(["commands", "agents", "skills", "rules", "CLAUDE.md", "worktrees", "scheduled_tasks.lock"])
const SETTINGS = new Set(["settings.json", "settings.local.json"])

type Found = { rel: string; link: boolean }

async function walk(dir: string, rel: string, out: Found[]): Promise<void> {
  for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
    const full = path.join(dir, name)
    const at = rel ? `${rel}/${name}` : name
    const info = await lstat(full).catch(() => undefined)
    if (info?.isDirectory()) await walk(full, at, out)
    else if (info?.isSymbolicLink()) out.push({ rel: at, link: true })
    else if (info?.isFile()) out.push({ rel: at, link: false })
  }
}

const inside = (root: string, file: string) => file === root || file.startsWith(root + path.sep)

/** Один файл: что с ним сделать или почему нет. */
async function leaf(env: Env, input: { root: string; real: string; own: string; found: Found }) {
  const origin = path.join(input.root, ".claude", input.found.rel)
  const to = path.join(input.own, input.found.rel)
  if (input.found.link) {
    const target = await realpath(origin).catch(() => undefined)
    if (!target || !inside(input.real, target))
      return { origin, state: "excluded" as const, reason: env.t("the link points outside the project") }
  }
  if (await lstat(to).catch(() => undefined)) return { origin, state: "exists" as const }
  return { origin, action: { do: "file" as const, from: origin, to, rel: input.found.rel } }
}

/** Группа «Другие файлы из .claude»: по папке верхнего уровня, внутри — её файлы. */
export async function claudeFileEntries(env: Env, root: string, own: string): Promise<Entry[]> {
  const base = path.join(root, ".claude")
  const real = await realpath(root).catch(() => root)
  const out: Entry[] = []
  for (const name of (await readdir(base).catch(() => [] as string[])).sort()) {
    const detail = `.claude/${name}`
    if (SETTINGS.has(name)) {
      const reason = env.t("hooks, permissions and model are Buff Code’s own")
      out.push({
        key: itemKey(KIND, { source: "claude", name }),
        name,
        source: "claude",
        detail,
        state: "excluded",
        reason,
      })
      continue
    }
    if (ELSEWHERE.has(name) || name.startsWith("agent-memory")) continue
    const info = await lstat(path.join(base, name)).catch(() => undefined)
    const found: Found[] = []
    if (info?.isDirectory()) await walk(path.join(base, name), name, found)
    else if (info) found.push({ rel: name, link: info.isSymbolicLink() })
    const hidden = await Git.ignored(
      root,
      found.map((item) => `.claude/${item.rel}`),
    )
    const kept = found.filter((item) => !hidden.has(`.claude/${item.rel}`))
    if (!kept.length) continue
    if (!info?.isDirectory()) {
      const one = await leaf(env, { root, real, own, found: kept[0]! })
      out.push({ key: itemKey(KIND, { source: "claude", name }), name, source: "claude", detail, ...one })
      continue
    }
    const parent = itemKey(KIND, { source: "claude", name })
    const children: Entry[] = []
    for (const item of kept) {
      const child = item.rel.slice(name.length + 1)
      const one = await leaf(env, { root, real, own, found: item })
      children.push({ key: itemKey(parent, { source: "claude", name: child }), name: child, source: "claude", ...one })
    }
    const all = children.every((child) => child.state === "exists")
    out.push({ key: parent, name, source: "claude", detail, ...(all ? { state: "exists" as const } : {}), children })
  }
  return out
}

/** Перенесённые пути (относительно .claude/) и папки, в которых они лежат. */
export function movedPaths(rels: readonly string[]): ReadonlySet<string> {
  const out = new Set<string>()
  for (const rel of rels) for (let at = rel; at && at !== "."; at = path.posix.dirname(at)) out.add(at)
  return out
}

const REF = /\.claude\/([\w.\-/]+)/g

/**
 * Ссылки `.claude/<путь>` на перенесённое — на `.buffcode/<путь>`. Путь из дома (`~/.claude/…`,
 * `$HOME/.claude/…`) и часть другого имени не трогаются; на то, что не перенесено, — тоже.
 */
export function rewriter(moved: ReadonlySet<string>): (text: string) => string {
  if (!moved.size) return (text) => text
  return (text) =>
    text.replace(REF, (match: string, raw: string, at: number) => {
      const before = text.slice(Math.max(0, at - 24), at)
      if (/[\w.-]$/.test(before)) return match
      if (before.endsWith("/") && !/(^|[^\w.])\.\/$/.test(before) && !/PROJECT_DIR["}]?\/$/.test(before)) return match
      for (let rel = raw; rel; rel = rel.slice(0, -1)) {
        if (moved.has(rel.replace(/\/$/, ""))) return `.buffcode/${raw}`
        if (!/[./,;:)]$/.test(rel)) break
      }
      return match
    })
}

/** Текст — правится; двоичное (есть нулевой байт) — как есть. */
const isText = (bytes: Buffer) => !bytes.subarray(0, 8000).includes(0)

/** Перенести один файл; `false` — на месте уже что-то есть. */
export async function copy(action: { from: string; to: string }, rewrite: (text: string) => string): Promise<boolean> {
  if (await lstat(action.to).catch(() => undefined)) return false
  await mkdir(path.dirname(action.to), { recursive: true })
  const info = await lstat(action.from)
  try {
    if (info.isSymbolicLink()) await symlink(await readlink(action.from), action.to)
    else {
      const bytes = await readFile(action.from)
      const content = isText(bytes) ? rewrite(bytes.toString("utf8")) : bytes
      await writeFile(action.to, content, { flag: "wx" })
      await chmod(action.to, info.mode & 0o777)
    }
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false
    throw err
  }
}

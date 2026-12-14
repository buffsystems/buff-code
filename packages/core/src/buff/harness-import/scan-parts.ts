// Buff (#1138): части поиска, общие для машины и проекта: серверы MCP, команды и агенты, память,
// «уже работает». Каждая часть читает файлы источника и отвечает элементами предложения с
// действиями; что в Buff Code уже есть, помечено «уже есть».
import path from "node:path"
import { itemKey } from "@opencode/schema/buff-harness-import"
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { claudeAgent, claudeCommand, codexAgent, codexPrompt, type Converted } from "./customs.js"
import { shortPath } from "./homes.js"
import { fromClaude, fromCodex, serverName } from "./mcp.js"
import { claudeNotes, known, markdownFiles, present, type Note } from "./memory.js"
import type { Entry, Env } from "./model.js"
import { filesUnder, isDir, isFile, text, tomlOf, type Read } from "./read.js"
import { customTaken, serversIn, serverTaken } from "./targets.js"
import type { BuffMemoryStore } from "../memory-store.js"

type Kind = BuffHarnessImport.GroupKind
type Source = BuffHarnessImport.Source

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Элемент под группой `kind`; ключ — по имени, так что имена в группе должны быть разными. */
export const entry = (kind: string, fields: Omit<Entry, "key">): Entry => ({ key: itemKey(kind, fields), ...fields })

/** Файл, который не прочитан: один элемент с причиной. */
export const unreadable = (kind: Kind, source: Source, name: string, reason: string): Entry =>
  entry(kind, { name, source, state: "unreadable", reason, detail: undefined })

/** Одно имя — один ключ: повтор получает номер. */
export function uniqueNames<A extends { name: string; source: Source }>(items: A[]): A[] {
  const seen = new Set<string>()
  return items.map((item) => {
    let name = item.name
    for (let n = 2; seen.has(`${item.source}:${name}`); n++) name = `${item.name} (${n})`
    seen.add(`${item.source}:${name}`)
    return name === item.name ? item : { ...item, name }
  })
}

/** Серверы MCP одного места источника — в файл настроек Buff Code `file`. */
export async function mcpEntries(
  env: Env,
  kind: Kind,
  input: { source: Source; origin: string; servers: Read; file: string; detail?: string },
): Promise<Entry[]> {
  const detail = input.detail ?? shortPath(env.homes.home, input.origin)
  if (!input.servers) return []
  if (!input.servers.ok) return [unreadable(kind, input.source, detail, input.servers.reason)]
  const taken = await serversIn(input.file)
  return Object.entries(input.servers.value).map(([raw, config]) => {
    const name = serverName(raw)
    const converted = (input.source === "claude" ? fromClaude : fromCodex)(config, env.t)
    if (!converted.ok)
      return entry(kind, { name, source: input.source, detail, state: "unreadable", reason: converted.reason })
    if (!taken)
      return entry(kind, {
        name,
        source: input.source,
        detail,
        state: "unreadable",
        reason: env.t("Buff Code’s settings file {file} has a markup error", {
          file: shortPath(env.homes.home, input.file),
        }),
      })
    return entry(kind, {
      name,
      source: input.source,
      detail,
      origin: input.origin,
      ...(serverTaken(taken, name) ? { state: "exists" as const } : {}),
      ...(converted.notes.length ? { notes: converted.notes } : {}),
      action: { do: "mcp", file: input.file, name, config: converted.config },
    })
  })
}

/** `[mcp_servers]` из TOML Codex (уже прочитанного). */
export const codexServers = (toml: Read): Read =>
  toml && toml.ok ? (record(toml.value.mcp_servers) ? { ok: true, value: toml.value.mcp_servers } : undefined) : toml

/** `mcpServers` из JSON Claude Code (уже прочитанного) или из его части. */
export const claudeServers = (
  json: Read,
  pick: (value: Record<string, unknown>) => unknown = (v) => v.mcpServers,
): Read => {
  if (!json || !json.ok) return json
  const servers = pick(json.value)
  return record(servers) && Object.keys(servers).length ? { ok: true, value: servers } : undefined
}

interface CustomSource {
  source: Source
  kind: "command" | "agent"
  dir: string
  ext: ".md" | ".toml"
  nested: boolean
  convert: (relative: string, content: string) => Converted
}

/** Команды и агенты источника — файлами в каталог настроек Buff Code `root`. */
export async function customEntries(env: Env, sources: CustomSource[], root: string): Promise<Entry[]> {
  const out: Entry[] = []
  for (const from of sources) {
    for (const relative of await filesUnder(from.dir, from.ext, from.nested)) {
      const file = path.join(from.dir, relative)
      const content = (await text(file)) ?? ""
      const converted = from.convert(relative, content)
      const label = from.kind === "command" ? env.t("command") : env.t("agent")
      const shown = (id: string) => (from.kind === "command" ? `/${id}` : id)
      if (!converted.ok) {
        out.push(
          entry("commands", {
            name: shown(relative.replace(/\.(md|toml)$/i, "")),
            source: from.source,
            detail: label,
            state: "unreadable",
            reason: converted.reason,
          }),
        )
        continue
      }
      const custom = converted.custom
      out.push(
        entry("commands", {
          name: shown(custom.id),
          source: from.source,
          detail: label,
          origin: file,
          ...((await customTaken(root, custom.kind, custom.id)) ? { state: "exists" as const } : {}),
          ...(custom.notes.length ? { notes: custom.notes } : {}),
          action: { do: "custom", root, custom },
        }),
      )
    }
  }
  return uniqueNames(out).map((item) => ({ ...item, key: itemKey("commands", item) }))
}

export const claudeCommands = (env: Env, dir: string): CustomSource => ({
  source: "claude",
  kind: "command",
  dir,
  ext: ".md",
  nested: true,
  convert: (relative, content) => claudeCommand(relative, content, env.t),
})
export const claudeAgents = (env: Env, dir: string): CustomSource => ({
  source: "claude",
  kind: "agent",
  dir,
  ext: ".md",
  nested: false,
  convert: (relative, content) => claudeAgent(relative, content, env.t),
})
export const codexPrompts = (env: Env, dir: string): CustomSource => ({
  source: "codex",
  kind: "command",
  dir,
  ext: ".md",
  nested: false,
  convert: (relative, content) => codexPrompt(relative, content, env.t),
})
export const codexAgents = (env: Env, dir: string): CustomSource => ({
  source: "codex",
  kind: "agent",
  dir,
  ext: ".toml",
  nested: false,
  convert: (relative, content) => {
    const parsed = tomlOf(content, env.t)
    return parsed.ok ? codexAgent(relative, parsed.value, env.t) : parsed
  },
})

/**
 * Каталог памяти Claude Code (автопамять проекта или память агента) — в каталог памяти Buff Code.
 * Пусто — элемента нет; всё уже перенесено — «уже есть».
 */
export async function claudeMemoryEntry(
  env: Env,
  kind: Kind,
  input: { name: string; detail: (notes: number) => string; dir: string; place: BuffMemoryStore.Place },
): Promise<Entry | undefined> {
  const files = await markdownFiles(input.dir)
  if (!files.length) return undefined
  const { notes, unreadable: broken } = claudeNotes(input.dir, files, env.t)
  if (!notes.length && !broken.length) return undefined
  if (!notes.length)
    return entry(kind, {
      name: input.name,
      source: "claude",
      state: "unreadable",
      reason: broken.map((item) => `${item.name}: ${item.reason}`).join("; "),
    })
  return memoryEntry(env, kind, {
    source: "claude",
    name: input.name,
    detail: input.detail(notes.length),
    origin: input.dir,
    notes,
    place: input.place,
    broken: broken.map((item) => `${item.name}: ${item.reason}`),
  })
}

export async function memoryEntry(
  env: Env,
  kind: Kind,
  input: {
    source: Source
    name: string
    detail: string
    origin: string
    notes: Note[]
    place: BuffMemoryStore.Place
    broken?: string[]
  },
): Promise<Entry> {
  const have = await known(input.place.dir)
  const left = input.notes.filter((note) => !present(have, note))
  return entry(kind, {
    name: input.name,
    source: input.source,
    detail: input.detail,
    origin: input.origin,
    ...(left.length ? {} : { state: "exists" as const }),
    ...(input.broken?.length
      ? { notes: input.broken.map((line) => env.t("not read: {reason}", { reason: line })) }
      : {}),
    action: { do: "memory", place: input.place, notes: input.notes },
  })
}

/** Что Buff Code уже читает на месте: файлы инструкций и навыки. Показывается, не переносится. */
export async function worksEntries(
  env: Env,
  input: { files: [Source, string][]; dirs: [Source, string, "skills" | "files"][] },
  label: (file: string) => string = (file) => shortPath(env.homes.home, file),
): Promise<Entry[]> {
  const out: Entry[] = []
  for (const [source, file] of input.files)
    if (await isFile(file)) out.push(entry("works", { name: label(file), source }))
  for (const [source, dir, what] of input.dirs) {
    if (!(await isDir(dir))) continue
    const count =
      what === "skills"
        ? (await filesUnder(dir, ".md", true)).filter((file) => file.endsWith("SKILL.md")).length
        : (await filesUnder(dir, ".md", true)).length
    if (!count) continue
    out.push(
      entry("works", {
        name: label(dir),
        source,
        detail: what === "skills" ? env.t("skills: {n}", { n: count }) : env.t("files: {n}", { n: count }),
      }),
    )
  }
  return out
}

// Buff (#1138): поиск — что у Claude Code и Codex есть на машине и в проекте. Диск не обходится:
// только известные места источников и проекты, которые источники сами записали. Файлы источников
// только читаются.
import { readdir } from "node:fs/promises"
import path from "node:path"
import { itemKey } from "@opencode/schema/buff-harness-import"
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { BuffAgentMemory } from "../agent-memory.js"
import { BuffMemoryFiles } from "../memory-files.js"
import type { ChatRef } from "./chat-seam.js"
import { baseName, projectDirCandidates, samePath, shortPath } from "./homes.js"
import { codexNotes, markdownFiles } from "./memory.js"
import type { Entry, Env, Group, Scanned } from "./model.js"
import { HarnessChatsClaudeCode } from "./chats/index.js"
import { canonicalOf, isFile, json, text, toml } from "./read.js"
import {
  claudeAgents,
  claudeCommands,
  claudeMemoryEntry,
  claudeServers,
  codexAgents,
  codexPrompts,
  codexServers,
  customEntries,
  entry,
  mcpEntries,
  memoryEntry,
  uniqueNames,
  worksEntries,
} from "./scan-parts.js"
import { personalDir, projectConfigFile, userConfigFile } from "./targets.js"
import { BuffProjectDir } from "../project-dir.js"
import { claudeFileEntries } from "./claude-files.js"
import { claudeInstructionEntries } from "./claude-instructions.js"

type Kind = BuffHarnessImport.GroupKind
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const group = (kind: Kind, entries: Entry[]): Group[] => (entries.length ? [{ kind, entries }] : [])

/** Проект, который сейчас открыт: его номер в Buff Code, корень и главный каталог. */
export interface OpenProject {
  id: string
  name: string
  directory: string
  canonical: string
  /** A folder Buff Code keeps no personal project settings for: its own servers go to its .buffcode/. */
  folder?: boolean
}

/** Каталоги памяти Claude Code в `~/.claude/projects` и рабочий каталог, записанный в их чатах. */
async function claudeProjectDirs(
  claudeHome: string,
  known: readonly string[],
): Promise<{ dir: string; cwd?: string }[]> {
  const root = path.join(claudeHome, "projects")
  const names = await readdir(root).catch(() => [] as string[])
  return Promise.all(
    names.sort().map(async (name) => {
      const recorded = known.find((item) => projectDirCandidates([name], item).length)
      if (recorded) return { dir: path.join(root, name), cwd: recorded }
      const first = (await readdir(path.join(root, name)).catch(() => [] as string[])).find((file) =>
        file.endsWith(".jsonl"),
      )
      const cwd = first
        ? (await HarnessChatsClaudeCode.peek(path.join(root, name, first)).catch(() => undefined))?.cwd
        : undefined
      return { dir: path.join(root, name), ...(cwd ? { cwd } : {}) }
    }),
  )
}

const claudeProjectsOf = (claudeJson: Awaited<ReturnType<typeof json>>): string[] =>
  claudeJson?.ok && record(claudeJson.value.projects) ? Object.keys(claudeJson.value.projects) : []

const codexProjectsOf = (config: Awaited<ReturnType<typeof toml>>): string[] =>
  config?.ok && record(config.value.projects) ? Object.keys(config.value.projects) : []

/** `@путь` к файлу для файла инструкций (#1137): в доме — `~/…` с прямыми косыми, пробелы экранированы. */
const importLine = (home: string, file: string) => {
  const short = shortPath(home, file)
  const portable = short.startsWith("~") ? `~/${short.slice(2).replaceAll("\\", "/")}` : file
  return `@${portable.replaceAll(" ", "\\ ")}`
}

const notesDetail = (env: Env) => (n: number) => env.t("notes: {n}", { n })

const dateOf = (env: Env, ms: number) => {
  const date = new Date(ms)
  const sameYear = date.getFullYear() === new Date(env.now()).getFullYear()
  return new Intl.DateTimeFormat(env.locale === "en" ? "en-GB" : "ru-RU", {
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  })
    .format(date)
    .replace(/\s*г\.$/, "")
}

/** Проекты по записям источников: только папки, которые есть на диске, без повторов. */
async function projectEntries(env: Env, recorded: [BuffHarnessImport.Source, string][]): Promise<Entry[]> {
  const buff = await env.projects()
  const seen = new Set<string>()
  const out: Entry[] = []
  for (const [source, dir] of recorded) {
    const canonical = await canonicalOf(dir)
    if (!canonical || seen.has(canonical) || samePath(canonical, env.homes.home)) continue
    seen.add(canonical)
    const exists = buff.some((project) => samePath(project.canonical, canonical))
    out.push(
      entry("projects", {
        name: shortPath(env.homes.home, canonical),
        source,
        origin: dir,
        ...(exists ? { state: "exists" as const } : {}),
        action: { do: "project", directory: canonical },
      }),
    )
  }
  return out
}

/** Чаты по проектам: у проекта (и у «вне проектов») — по элементу на источник, его чаты — частями. */
async function chatEntries(env: Env, chats: readonly ChatRef[], imported: ReadonlySet<string>): Promise<Entry[]> {
  const canon = new Map<string, Promise<string | undefined>>()
  const canonical = (dir: string) => {
    if (!canon.has(dir)) canon.set(dir, canonicalOf(dir))
    return canon.get(dir)!
  }
  const buckets = new Map<string, { source: BuffHarnessImport.Source; directory?: string; chats: ChatRef[] }>()
  for (const chat of chats) {
    const real = chat.cwd ? await canonical(chat.cwd) : undefined
    const directory = real && !samePath(real, env.homes.home) ? real : undefined
    const key = `${chat.source}:${directory ?? ""}`
    const bucket = buckets.get(key) ?? { source: chat.source, ...(directory ? { directory } : {}), chats: [] }
    bucket.chats.push(chat)
    buckets.set(key, bucket)
  }
  const ordered = [...buckets.values()].sort(
    (a, b) => (a.directory ? 0 : 1) - (b.directory ? 0 : 1) || b.chats.length - a.chats.length,
  )
  const items = uniqueNames(
    ordered.map((bucket) => ({
      name: bucket.directory ? baseName(bucket.directory) : env.t("Outside projects"),
      source: bucket.source,
      bucket,
    })),
  )
  return items.map(({ name, source, bucket }) => {
    const parent = itemKey("chats", { source, name })
    const children = uniqueNames(
      bucket.chats
        .sort((a, b) => b.updated - a.updated)
        .map((chat) => ({
          name: chat.title || env.t("Chat of {date}", { date: dateOf(env, chat.updated) }),
          source: chat.source,
          chat,
        })),
    ).map(({ name: title, chat }) => ({
      key: itemKey(parent, { source: chat.source, name: title }),
      name: title,
      source: chat.source,
      detail: dateOf(env, chat.updated),
      origin: chat.file,
      ...(imported.has(`${chat.source}:${chat.id}`) ? { state: "exists" as const } : {}),
      action: { do: "chat" as const, ref: chat, directory: bucket.directory ?? env.homes.home },
    }))
    return {
      key: parent,
      name,
      source,
      count: children.length,
      ...(children.every((child) => child.state) ? { state: "exists" as const } : {}),
      children,
    }
  })
}

/** Предложение машины. `chats` — найденные чаты (их ищут отдельно: это самое долгое). */
export async function scanMachine(
  env: Env,
  chats: readonly ChatRef[],
  importedChats: ReadonlySet<string>,
): Promise<Scanned> {
  const { homes, buff, t } = env
  const claudeJson = await json(homes.claudeJson, t)
  const codexConfig = await toml(path.join(homes.codex, "config.toml"), t)
  const userFile = await userConfigFile(buff.config)

  const mcp = [
    ...(await mcpEntries(env, "mcp", {
      source: "claude",
      origin: homes.claudeJson,
      servers: claudeServers(claudeJson),
      file: userFile,
    })),
    ...(await mcpEntries(env, "mcp", {
      source: "codex",
      origin: path.join(homes.codex, "config.toml"),
      servers: codexServers(codexConfig),
      file: userFile,
    })),
  ]
  const commands = await customEntries(
    env,
    [
      claudeCommands(env, path.join(homes.claude, "commands")),
      codexPrompts(env, path.join(homes.codex, "prompts")),
      claudeAgents(env, path.join(homes.claude, "agents")),
      codexAgents(env, path.join(homes.codex, "agents")),
    ],
    buff.config,
  )

  const instructions: Entry[] = []
  for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
    const from = path.join(homes.codex, name)
    if (!((await text(from)) ?? "").trim()) continue
    const to = path.join(buff.config, "AGENTS.md")
    const claudeFile = path.join(homes.claude, "CLAUDE.md")
    const imports = (await isFile(claudeFile)) ? importLine(homes.home, claudeFile) : undefined
    instructions.push(
      entry("instructions", {
        name: shortPath(homes.home, from),
        source: "codex",
        origin: from,
        ...((await isFile(to)) ? { state: "exists" as const } : {}),
        action: { do: "instructions", from, to, ...(imports ? { imports } : {}) },
      }),
    )
    break
  }

  const memory: Entry[] = []
  for (const dirName of ["memories", "memories_v2"]) {
    const dir = path.join(homes.codex, dirName)
    const files = (await markdownFiles(dir)).filter(
      (file) => file.name === "MEMORY.md" || file.name === "memory_summary.md",
    )
    if (!files.length) continue
    const notes = codexNotes(dir, files)
    memory.push(
      await memoryEntry(env, "memory", {
        source: "codex",
        name: shortPath(homes.home, dir),
        detail: notesDetail(env)(notes.length),
        origin: dir,
        notes,
        place: { dir: BuffMemoryFiles.accountDir(buff.config), type: "user" },
      }),
    )
  }

  const recordedClaude = claudeProjectsOf(claudeJson)
  const claudeMemory: Entry[] = []
  for (const { dir, cwd } of await claudeProjectDirs(homes.claude, recordedClaude)) {
    if (!(await markdownFiles(path.join(dir, "memory"))).length) continue
    const canonical = cwd ? await canonicalOf(cwd) : undefined
    if (!canonical) {
      claudeMemory.push(
        entry("claudeMemory", {
          name: cwd ? baseName(cwd) : path.basename(dir),
          source: "claude",
          state: "unreadable",
          reason: t("the project folder is not on this machine"),
        }),
      )
      continue
    }
    const found = await claudeMemoryEntry(env, "claudeMemory", {
      name: baseName(canonical),
      detail: notesDetail(env),
      dir: path.join(dir, "memory"),
      place: { dir: BuffMemoryFiles.projectDir(buff.data, canonical), type: "project" },
    })
    if (found) claudeMemory.push(found)
  }
  for (const agent of (await readdir(path.join(homes.claude, "agent-memory")).catch(() => [] as string[])).sort()) {
    const found = await claudeMemoryEntry(env, "claudeMemory", {
      name: agent,
      detail: () => t("agent memory"),
      dir: path.join(homes.claude, "agent-memory", agent),
      place: {
        dir: BuffAgentMemory.dir("user", agent, { user: buff.config, data: buff.data, project: "", canonical: "" }),
        type: "project",
      },
    })
    if (found) claudeMemory.push(found)
  }

  const projects = await projectEntries(env, [
    ...recordedClaude.map((dir) => ["claude", dir] as [BuffHarnessImport.Source, string]),
    ...chats.flatMap((chat) => (chat.cwd ? [[chat.source, chat.cwd] as [BuffHarnessImport.Source, string]] : [])),
    ...codexProjectsOf(codexConfig).map((dir) => ["codex", dir] as [BuffHarnessImport.Source, string]),
  ])

  const works = await worksEntries(env, {
    files: [["claude", path.join(homes.claude, "CLAUDE.md")]],
    dirs: [
      ["claude", path.join(homes.claude, "skills"), "skills"],
      ["codex", path.join(homes.home, ".agents", "skills"), "skills"],
    ],
  })

  return {
    scope: "machine",
    groups: [
      ...group(
        "mcp",
        uniqueNames(mcp).map((item) => ({ ...item, key: itemKey("mcp", item) })),
      ),
      ...group("commands", commands),
      ...group("instructions", instructions),
      ...group("memory", memory),
      ...group(
        "claudeMemory",
        uniqueNames(claudeMemory).map((item) => ({ ...item, key: itemKey("claudeMemory", item) })),
      ),
      ...group("projects", projects),
      ...group("chats", await chatEntries(env, chats, importedChats)),
      ...group("works", works),
    ],
  }
}

/** Предложение проекта: его файлы Claude Code и Codex, его память и личные серверы. */
export async function scanProject(env: Env, project: OpenProject): Promise<Scanned> {
  const { homes, buff, t } = env
  const root = project.directory
  const own = BuffProjectDir.of(root)
  const projectFile = await projectConfigFile(root)
  const codexConfig = await toml(path.join(root, ".codex", "config.toml"), t)

  const mcp = [
    ...(await mcpEntries(env, "mcp", {
      source: "claude",
      origin: path.join(root, ".mcp.json"),
      detail: ".mcp.json",
      servers: claudeServers(await json(path.join(root, ".mcp.json"), t)),
      file: projectFile,
    })),
    ...(await mcpEntries(env, "mcp", {
      source: "codex",
      origin: path.join(root, ".codex", "config.toml"),
      detail: ".codex/config.toml",
      servers: codexServers(codexConfig),
      file: projectFile,
    })),
  ]

  const commands = await customEntries(
    env,
    [
      claudeCommands(env, path.join(root, ".claude", "commands")),
      claudeAgents(env, path.join(root, ".claude", "agents")),
      codexAgents(env, path.join(root, ".codex", "agents")),
    ],
    own,
  )

  // Личные серверы проекта у Claude Code — в ~/.claude.json под путём проекта (или его рабочего дерева).
  const claudeJson = await json(homes.claudeJson, t)
  const personal = await mcpEntries(env, project.folder ? "mcp" : "personalMcp", {
    source: "claude",
    origin: homes.claudeJson,
    ...(project.folder
      ? {
          detail: t(
            "yours, from ~/.claude.json: this folder has no personal project settings, so the tokens stay in its .buffcode/",
          ),
        }
      : {}),
    servers: claudeServers(claudeJson, (value) => {
      if (!record(value.projects)) return undefined
      const merged: Record<string, unknown> = {}
      for (const [dir, info] of Object.entries(value.projects))
        if ([root, project.canonical].some((item) => samePath(item, dir)) && record(info) && record(info.mcpServers))
          Object.assign(merged, info.mcpServers)
      return merged
    }),
    file: project.folder ? projectFile : await userConfigFile(personalDir(buff.config, project.id)),
  })
  // Without personal settings its own servers join the folder's: the same name — its own wins, as in Claude Code.
  const own_ = new Set(project.folder ? personal.map((item) => item.name) : [])
  const servers = [...mcp.filter((item) => !own_.has(item.name)), ...(project.folder ? personal : [])]

  const memory: Entry[] = []
  const projectsRoot = path.join(homes.claude, "projects")
  const names = await readdir(projectsRoot).catch(() => [] as string[])
  const autoDirs = [...new Set([root, project.canonical].flatMap((dir) => projectDirCandidates(names, dir)))]
  for (const name of autoDirs) {
    const found = await claudeMemoryEntry(env, "memory", {
      name: "MEMORY.md",
      detail: (n) => t("auto memory, notes: {n}", { n }),
      dir: path.join(projectsRoot, name, "memory"),
      place: { dir: BuffMemoryFiles.projectDir(buff.data, project.canonical), type: "project" },
    })
    if (found) memory.push(found)
  }
  const where = { user: buff.config, data: buff.data, project: root, canonical: project.canonical }
  for (const [dirName, scope] of [
    ["agent-memory", "project"],
    ["agent-memory-local", "local"],
  ] as const) {
    for (const agent of (await readdir(path.join(root, ".claude", dirName)).catch(() => [] as string[])).sort()) {
      const found = await claudeMemoryEntry(env, "memory", {
        name: agent,
        detail: () => t("agent memory"),
        dir: path.join(root, ".claude", dirName, agent),
        place: { dir: BuffAgentMemory.dir(scope, agent, where), type: "project" },
      })
      if (found) memory.push(found)
    }
  }

  const files = await claudeFileEntries(env, root, own)
  const instructions = await claudeInstructionEntries(env, root)
  const works = await worksEntries(
    env,
    {
      files: [["codex", path.join(root, "AGENTS.md")]],
      dirs: [
        ["claude", path.join(root, ".claude", "rules"), "files"],
        ["claude", path.join(root, ".claude", "skills"), "skills"],
        ["codex", path.join(root, ".agents", "skills"), "skills"],
      ],
    },
    (file) => path.relative(root, file).replaceAll("\\", "/"),
  )

  return {
    scope: "project",
    project: { id: project.id, name: project.name, directory: root },
    groups: [
      ...group("mcp", servers),
      ...group("commands", commands),
      ...group("claudeFiles", files),
      ...group("claudeInstructions", instructions.hidden),
      ...group(
        "memory",
        uniqueNames(memory).map((item) => ({ ...item, key: itemKey("memory", item) })),
      ),
      ...group("personalMcp", project.folder ? [] : personal),
      ...group("works", [...instructions.works, ...works]),
    ],
  }
}

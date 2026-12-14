import { describe, expect, test } from "bun:test"
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { Schema } from "effect"
import { BuffAgentMemory } from "../../../src/buff/agent-memory"
import { BuffMcpFile } from "../../../src/buff/mcp-file"
import { BuffMemoryFiles } from "../../../src/buff/memory-files"
import { BuffMemoryStore } from "../../../src/buff/memory-store"
import { HarnessImport } from "../../../src/buff/harness-import/index"
import { InstructionImports } from "../../../src/instructions/imports"
import { ServerConfig } from "@opencode/schema/mcp"
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { checksums, home, type Home } from "./fixture"

const items = (offer: BuffHarnessImport.Offer, kind: BuffHarnessImport.GroupKind) =>
  offer.groups.find((group) => group.kind === kind)?.items ?? []
const state = (offer: BuffHarnessImport.Offer, key: string) =>
  offer.groups
    .flatMap((group) => group.items.flatMap((item) => [item, ...(item.children ?? [])]))
    .find((item) => item.key === key)
/** Все ключи, которые можно отметить: так предложение открывается. */
const everything = (offer: BuffHarnessImport.Offer) =>
  offer.groups
    .filter((group) => group.kind !== "works")
    .flatMap((group) => group.items.flatMap((item) => (item.children ? (item.state ? [] : item.children) : [item])))
    .filter((item) => !item.state)
    .map((item) => item.key)

async function machine(h: Home, imported = new Set<string>()) {
  const env = h.env()
  const chats = [
    ...(await HarnessImport.claudeChats(env.homes.claude)),
    ...(await HarnessImport.codexChats(env.homes.codex)),
  ]
  return HarnessImport.scanMachine(env, chats, imported)
}
const deps = (h: Home): HarnessImport.ApplyDeps => ({
  env: h.env(),
  resolveProject: async (directory) => {
    h.projects.push({ id: `p${h.projects.length}`, canonical: directory })
  },
})
const userConfig = async (h: Home) => BuffMcpFile.servers(await readFile(path.join(h.config, "buffcode.jsonc"), "utf8"))

describe("машина (#1138)", () => {
  test("находит всё по местам источников; что Buff Code не может — «не прочитан» с причиной", async () => {
    await using h = await home("machine")
    const offer = HarnessImport.offerOf(await machine(h), "unanswered")
    expect(offer.offer).toBe(true)
    expect(offer.groups.map((group) => group.kind)).toEqual([
      "mcp",
      "commands",
      "instructions",
      "memory",
      "claudeMemory",
      "projects",
      "chats",
      "works",
    ])
    expect(items(offer, "mcp").map((item) => [item.key, item.state ?? "ok", item.reason ?? ""])).toEqual([
      ["mcp/claude:github", "ok", ""],
      ["mcp/claude:postgres", "ok", ""],
      ["mcp/claude:linear", "ok", ""],
      ["mcp/claude:events", "ok", ""],
      ["mcp/claude:sockets", "ok", ""],
      [
        "mcp/claude:vault",
        "unreadable",
        "it takes its headers from a command (headersHelper) — Buff Code cannot do that",
      ],
      ["mcp/claude:playwright", "ok", ""],
      ["mcp/claude:grpc-thing", "unreadable", "unknown server type «grpc»"],
      ["mcp/codex:sentry", "ok", ""],
      ["mcp/codex:context7", "ok", ""],
      ["mcp/codex:secure", "ok", ""],
    ])
    expect(items(offer, "commands").map((item) => `${item.name}:${item.detail}:${item.state ?? "ok"}`)).toEqual([
      "/frontend/component:command:ok",
      "/plain:command:ok",
      "/review-pr:command:ok",
      "/standup:command:unreadable",
      "/changelog:command:ok",
      "/refactor:command:ok",
      "code-reviewer:agent:ok",
      "nameless:agent:unreadable",
      "test-runner:agent:ok",
      "broken:agent:unreadable",
      "docs-writer:agent:ok",
    ])
    expect(items(offer, "instructions").map((item) => [item.name, item.notes])).toEqual([
      ["~/.codex/AGENTS.md", undefined],
    ])
    expect(items(offer, "memory").map((item) => `${item.name}:${item.detail}`)).toEqual(["~/.codex/memories:notes: 2"])
    // Длинный путь (>200 знаков) находится по отпечатку, ушедший проект — с причиной.
    expect(items(offer, "claudeMemory").map((item) => `${item.name}:${item.state ?? item.detail}`)).toEqual([
      expect.stringMatching(/^a-very-long-project-name.*:notes: 1$/),
      "gone:unreadable",
      "shop-api:notes: 3",
      "code-reviewer:agent memory",
    ])
    // Только папки, которые есть: удалённой и Windows-пути с другой машины нет.
    expect(items(offer, "projects").map((item) => item.name)).toEqual([
      "~/work/shop-api",
      expect.stringMatching(/^~\/work\/a-very-long/),
      "~/work/data-pipeline",
    ])
    expect(items(offer, "chats").map((item) => [item.name, item.source, item.count])).toEqual([
      [expect.stringMatching(/^a-very-long/), "claude", 1],
      ["shop-api", "claude", 1],
      ["data-pipeline", "codex", 1],
      ["Outside projects", "claude", 1],
    ])
    expect(state(offer, "chats/claude:shop-api/claude:A mail queue on Redis")?.detail).toBe("12 November")
    expect(state(offer, "chats/codex:data-pipeline/codex:Analyse the deploy process")).toBeDefined()
    expect(items(offer, "works").map((item) => item.name)).toEqual(["~/.claude/CLAUDE.md", "~/.claude/skills"])
  })

  test("перенос: серверы, команды, агенты, инструкции, память, проекты; оригиналы не тронуты; повтор — без дублей", async () => {
    await using h = await home("machine")
    const before = await checksums(h.home)
    // Свой сервер и своя команда Buff Code с тем же именем — не перезаписываются.
    await writeFile(
      path.join(h.config, "buffcode.jsonc"),
      '{\n  // mine\n  "mcp": { "servers": { "playwright": { "type": "local", "command": ["mine"] } } }\n}\n',
    )
    await mkdir(path.join(h.config, "commands"), { recursive: true })
    await writeFile(path.join(h.config, "commands", "plain.md"), "my own plain\n")

    const scanned = await machine(h)
    const offer = HarnessImport.offerOf(scanned, "unanswered")
    expect(state(offer, "mcp/claude:playwright")?.state).toBe("exists")
    expect(state(offer, "commands/claude:/plain")?.state).toBe("exists")
    const picked = everything(offer).filter((key) => key !== "mcp/claude:github")
    const result = await HarnessImport.apply(deps(h), scanned, new Set(picked))

    expect(result.groups).toEqual([
      {
        kind: "mcp",
        moved: 7,
        already: 1,
        skipped: [
          { name: "vault", reason: "it takes its headers from a command (headersHelper) — Buff Code cannot do that" },
          { name: "grpc-thing", reason: "unknown server type «grpc»" },
        ],
        notes: expect.any(Array),
      },
      {
        kind: "commands",
        moved: 7,
        already: 1,
        skipped: [
          { name: "/standup", reason: "broken YAML header, line 4" },
          { name: "nameless", reason: "the agent has no description" },
          { name: "broken", reason: "broken TOML" },
        ],
        notes: expect.any(Array),
      },
      { kind: "instructions", moved: 1, already: 0, skipped: [] },
      { kind: "memory", moved: 1, already: 0, skipped: [] },
      {
        kind: "claudeMemory",
        moved: 3,
        already: 0,
        skipped: [{ name: "gone", reason: "the project folder is not on this machine" }],
        notes: [{ name: "shop-api", reason: "not read: broken.md: broken YAML header, line 4" }],
      },
      { kind: "projects", moved: 3, already: 0, skipped: [] },
    ])
    expect(result.chats.map((chat) => chat.ref.title).sort()).toEqual([
      "A mail queue on Redis",
      "Analyse the deploy process",
      "Deep tree question",
      "Windows path chat",
    ])
    expect(result.chats.find((chat) => chat.ref.title === "Windows path chat")?.directory).toBe(h.home)

    // Серверы — в файле пользователя, свой комментарий и свой сервер целы, github не отмечен.
    const text = await readFile(path.join(h.config, "buffcode.jsonc"), "utf8")
    expect(text).toContain("// mine")
    const servers = await userConfig(h)
    expect(Object.keys(servers).sort()).toEqual(
      ["context7", "events", "linear", "playwright", "postgres", "secure", "sentry", "sockets"].sort(),
    )
    expect(servers.playwright).toEqual({ type: "local", command: ["mine"] })
    for (const config of Object.values(servers)) Schema.decodeUnknownSync(ServerConfig)(config)
    expect(servers.linear).toMatchObject({ headers: { Authorization: "Bearer {env:LINEAR_KEY}" } })

    expect(await readFile(path.join(h.config, "commands", "plain.md"), "utf8")).toBe("my own plain\n")
    expect(await readFile(path.join(h.config, "commands", "frontend", "component.md"), "utf8")).toContain("$ARGUMENTS")
    expect((await readdir(path.join(h.config, "agents"))).sort()).toEqual([
      "code-reviewer.md",
      "docs-writer.md",
      "test-runner.md",
    ])
    // Свой AGENTS.md прячет ~/.claude/CLAUDE.md (compat=fallback) — он подключается импортом.
    const agents = await readFile(path.join(h.config, "AGENTS.md"), "utf8")
    expect(agents).toBe("# Global Codex rules\n\nPrefer small commits.\n\n@~/.claude/CLAUDE.md\n")
    expect(InstructionImports.references(agents, path.join(h.config, "AGENTS.md"), h.home)).toEqual([
      path.join(h.home, ".claude", "CLAUDE.md"),
    ])

    const shopMemory = {
      dir: BuffMemoryFiles.projectDir(h.data, path.join(h.home, "work", "shop-api")),
      type: "project" as const,
    }
    expect((await BuffMemoryStore.entries(shopMemory)).map((entry) => entry.name).sort()).toEqual([
      "deploy-window",
      "memory-index",
      "prefers-bun",
    ])
    const reviewer = {
      dir: BuffAgentMemory.dir("user", "code-reviewer", { user: h.config, data: h.data, project: "", canonical: "" }),
      type: "project" as const,
    }
    expect((await BuffMemoryStore.entries(reviewer)).map((entry) => [entry.name, entry.type])).toEqual([
      ["naming-rule", "feedback"],
    ])
    expect(h.projects.map((project) => path.relative(h.home, project.canonical))).toEqual([
      "work/shop-api",
      expect.stringMatching(/^work\/a-very-long/),
      "work/data-pipeline",
    ])

    // Оригиналы Claude Code и Codex не тронуты.
    expect(await checksums(h.home)).toEqual(before)

    // Повтор: всё «уже есть», ничего не переносится заново.
    const again = HarnessImport.offerOf(await machine(h), "imported")
    expect(again.offer).toBe(false)
    expect(everything(again)).toEqual([
      "mcp/claude:github",
      "chats/claude:a-very-long-project-name-that-goes-on-and-on-and-on-to-push-the-sanitized-directory-name-of-claude-code-past-two-hundred-characters-so-it-gets-cut-and-hashed-like-the-real-thing-does-on-deep-trees/claude:Deep tree question",
      "chats/claude:shop-api/claude:A mail queue on Redis",
      "chats/codex:data-pipeline/codex:Analyse the deploy process",
      "chats/claude:Outside projects/claude:Windows path chat",
    ])
    const second = await HarnessImport.apply(deps(h), await machine(h), new Set(picked))
    expect(second.groups.reduce((sum, group) => sum + group.moved, 0)).toBe(0)
    expect(await checksums(h.home)).toEqual(before)
  })

  test("инструкции Codex без ~/.claude/CLAUDE.md — копия как есть, без импорта", async () => {
    await using h = await home("machine")
    await rm(path.join(h.home, ".claude", "CLAUDE.md"))
    await HarnessImport.apply(deps(h), await machine(h), new Set(["instructions/codex:~/.codex/AGENTS.md"]))
    expect(await readFile(path.join(h.config, "AGENTS.md"), "utf8")).toBe(
      "# Global Codex rules\n\nPrefer small commits.\n",
    )
  })

  test("сломанные .claude.json и config.toml — по элементу «не прочитан» со строкой ошибки", async () => {
    await using h = await home("broken")
    const offer = HarnessImport.offerOf(await machine(h), "unanswered")
    expect(items(offer, "mcp")).toEqual([
      {
        key: "mcp/claude:~/.claude.json",
        name: "~/.claude.json",
        source: "claude",
        state: "unreadable",
        reason: "broken JSON, line 4",
      },
      {
        key: "mcp/codex:~/.codex/config.toml",
        name: "~/.codex/config.toml",
        source: "codex",
        state: "unreadable",
        reason: "broken TOML",
      },
    ])
    expect(items(offer, "commands").map((item) => item.name)).toEqual(["/ok"])
  })

  test("чистая машина — предлагать нечего", async () => {
    await using h = await home("empty")
    const offer = HarnessImport.offerOf(await machine(h), "unanswered")
    expect(offer).toEqual({ scope: "machine", groups: [], answer: "unanswered", importable: false, offer: false })
  })
})

describe("проект (#1138)", () => {
  const open = (h: Home): HarnessImport.OpenProject => ({
    id: "prj1",
    name: "shop-api",
    directory: path.join(h.home, "work", "shop-api"),
    canonical: path.join(h.home, "work", "shop-api"),
  })

  test("папка без личных настроек проекта (не в git): её личные серверы — в её .buffcode/, своё имя важнее", async () => {
    await using h = await home("machine")
    const folder = { ...open(h), id: "folder:x", folder: true }
    const scanned = await HarnessImport.scanProject(h.env(), folder)
    const offer = HarnessImport.offerOf(scanned, "unanswered")
    expect(offer.offer).toBe(true)
    const kinds = offer.groups.map((group) => group.kind)
    expect(kinds).not.toContain("personalMcp")
    const mcp = offer.groups.find((group) => group.kind === "mcp")!.items
    expect(mcp.map((item) => item.name)).toEqual(["postgres", "stripe", "github", "bench", "sentry", "grafana"])
    expect(mcp.find((item) => item.name === "sentry")!.detail).toBe(
      "yours, from ~/.claude.json: this folder has no personal project settings, so the tokens stay in its .buffcode/",
    )
    await HarnessImport.apply(deps(h), scanned, new Set(everything(offer)))
    const repo = BuffMcpFile.servers(await readFile(path.join(folder.directory, ".buffcode", "buffcode.json"), "utf8"))
    expect(Object.keys(repo).sort()).toEqual(["bench", "github", "grafana", "postgres", "sentry", "stripe"])
  })

  test("в репозиторий — .buffcode/; личные серверы — в личную папку проекта, не в репозиторий; память — в память проекта", async () => {
    await using h = await home("machine")
    const before = await checksums(h.home)
    const scanned = await HarnessImport.scanProject(h.env(), open(h))
    const offer = HarnessImport.offerOf(scanned, "unanswered")
    expect(offer.groups.map((group) => [group.kind, group.items.map((item) => item.name)])).toEqual([
      ["mcp", ["postgres", "stripe", "github", "bench"]],
      ["commands", ["/migrate", "api-reviewer", "bench"]],
      // Git для переноса ничего не значит: личные заметки и настройки тоже видны.
      ["claudeFiles", ["notes.private.md", "scripts", "settings.json", "settings.local.json", "workflows"]],
      ["claudeInstructions", ["CLAUDE.md", "services/billing/CLAUDE.md"]],
      ["memory", ["MEMORY.md", "api-reviewer", "scratch"]],
      ["personalMcp", ["sentry", "grafana"]],
      ["works", ["AGENTS.md", ".claude/rules", ".claude/skills"]],
    ])
    const result = await HarnessImport.apply(deps(h), scanned, new Set(everything(offer)))
    expect(result.groups.map((group) => [group.kind, group.moved, group.already])).toEqual([
      ["mcp", 4, 0],
      ["commands", 3, 0],
      ["claudeFiles", 6, 0],
      ["claudeInstructions", 2, 0],
      ["memory", 3, 0],
      ["personalMcp", 2, 0],
    ])
    const root = open(h).directory
    const repo = BuffMcpFile.servers(await readFile(path.join(root, ".buffcode", "buffcode.json"), "utf8"))
    expect(Object.keys(repo).sort()).toEqual(["bench", "github", "postgres", "stripe"])
    expect(JSON.stringify(repo)).not.toContain("sk-personal-token")
    const personal = BuffMcpFile.servers(
      await readFile(path.join(h.config, "projects", "prj1", "buffcode.jsonc"), "utf8"),
    )
    expect(personal.sentry).toMatchObject({ headers: { Authorization: "Bearer sk-personal-token" } })
    expect(await readdir(path.join(root, ".buffcode", "commands"))).toEqual(["migrate.md"])
    expect((await readdir(path.join(root, ".buffcode", "agents"))).sort()).toEqual(["api-reviewer.md", "bench.md"])
    const agentDir = BuffAgentMemory.dir("project", "api-reviewer", {
      user: h.config,
      data: h.data,
      project: root,
      canonical: root,
    })
    expect(agentDir).toBe(path.join(root, ".buff", "agent-memory", "api-reviewer"))
    expect((await BuffMemoryStore.entries({ dir: agentDir, type: "project" })).map((entry) => entry.name)).toEqual([
      "versioning",
    ])
    // Файлы источника в проекте — как были; новое — только в .buffcode/ и .buff/ (и .buff/ вложенной папки).
    const after = await checksums(h.home)
    const changed = Object.keys(after).filter((file) => after[file] !== before[file])
    expect(changed.every((file) => /^work\/shop-api\/(services\/billing\/)?\.buff(code)?\//.test(file))).toBe(true)
  })

  test("после переноса памяти на машине проект показывает её «уже есть»", async () => {
    await using h = await home("machine")
    const scanned = await machine(h)
    await HarnessImport.apply(deps(h), scanned, new Set(["claudeMemory/claude:shop-api"]))
    const offer = HarnessImport.offerOf(await HarnessImport.scanProject(h.env(), open(h)), "unanswered")
    expect(state(offer, "memory/claude:MEMORY.md")?.state).toBe("exists")
  })
})

describe("ответ на предложение (#1138)", () => {
  test("один на машину и один на проект; сломанное хранилище — как без ответа", () => {
    const none = HarnessImport.answers(undefined)
    expect(none).toEqual({ machine: "unanswered", projects: {} })
    const after = HarnessImport.answered(
      HarnessImport.answered(none, "machine", undefined, "declined"),
      "project",
      "p1",
      "imported",
    )
    expect(after).toEqual({ machine: "declined", projects: { p1: "imported" } })
    expect(HarnessImport.answers({ machine: "maybe", projects: { a: "declined", b: 3 } })).toEqual({
      machine: "unanswered",
      projects: { a: "declined" },
    })
  })
  test("предложение само — только без ответа и когда есть что перенести", async () => {
    await using h = await home("machine")
    const scanned = await machine(h)
    expect(HarnessImport.offerOf(scanned, "declined").offer).toBe(false)
    expect(HarnessImport.offerOf(scanned, "declined").importable).toBe(true)
  })
})

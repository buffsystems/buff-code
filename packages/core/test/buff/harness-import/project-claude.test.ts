import { describe, expect, test } from "bun:test"
import { lstat, mkdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { HarnessImport } from "../../../src/buff/harness-import/index"
import { InstructionExtras } from "../../../src/instructions/extras"
import { InstructionFiles } from "../../../src/instructions/files"
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { checksums, home, type Home } from "./fixture"

// Buff (#1138): в проекте — остальное из .claude/ и инструкции Claude Code, которые прячет AGENTS.md.

const git = (dir: string, ...args: string[]) => Bun.spawnSync(["git", "-C", dir, ...args])

/** Проект в git — для переноса это ничего не меняет: игнорируемое им тоже переносится. */
function open(h: Home, name = "shop-api"): HarnessImport.OpenProject {
  const directory = path.join(h.home, "work", name)
  git(directory, "init", "-q")
  return { id: "prj1", name, directory, canonical: directory }
}

const deps = (h: Home): HarnessImport.ApplyDeps => ({ env: h.env(), resolveProject: async () => {} })

const view = (items: readonly BuffHarnessImport.Item[]): unknown[] =>
  items.map((item) => ({
    name: item.name,
    ...(item.detail ? { detail: item.detail } : {}),
    ...(item.state ? { state: item.state } : {}),
    ...(item.reason ? { reason: item.reason } : {}),
    ...(item.children ? { children: view(item.children) } : {}),
  }))
const group = (offer: BuffHarnessImport.Offer, kind: BuffHarnessImport.GroupKind) =>
  offer.groups.find((item) => item.kind === kind)?.items ?? []
const keys = (offer: BuffHarnessImport.Offer, kind: BuffHarnessImport.GroupKind) =>
  group(offer, kind)
    .flatMap((item) => item.children ?? [item])
    .filter((item) => !item.state)
    .map((item) => item.key)

/** Ссылка наружу и ссылка внутрь проекта — их в репозитории с образцами не держат. */
async function links(root: string, h: Home) {
  await writeFile(path.join(h.home, "outside.sh"), "echo outside\n")
  await symlink(path.join(h.home, "outside.sh"), path.join(root, ".claude", "scripts", "shared.sh"))
  await symlink("../../README.md", path.join(root, ".claude", "workflows", "readme.md"))
}

const OUTSIDE = "the link points outside the project"

describe("другие файлы из .claude (#1138)", () => {
  test("по папкам и файлам, настройки и игнорируемое git тоже; ссылка наружу — «не переносится» с причиной; своё — не показывается", async () => {
    await using h = await home("machine")
    const project = open(h)
    await links(project.directory, h)
    // Замок запланированных задач — живое состояние запущенного Claude Code, не настройка проекта.
    await writeFile(path.join(project.directory, ".claude", "scheduled_tasks.lock"), '{"pid":1}')
    const offer = HarnessImport.offerOf(await HarnessImport.scanProject(h.env(), project), "unanswered")
    expect(offer.groups.map((item) => item.kind)).toEqual([
      "mcp",
      "commands",
      "claudeFiles",
      "claudeInstructions",
      "memory",
      "personalMcp",
      "works",
    ])
    expect(view(group(offer, "claudeFiles"))).toEqual([
      { name: "notes.private.md", detail: ".claude/notes.private.md" },
      {
        name: "scripts",
        detail: ".claude/scripts",
        children: [{ name: "check.sh" }, { name: "shared.sh", state: "excluded", reason: OUTSIDE }],
      },
      { name: "settings.json", detail: ".claude/settings.json" },
      { name: "settings.local.json", detail: ".claude/settings.local.json" },
      {
        name: "workflows",
        detail: ".claude/workflows",
        children: [{ name: "deploy.md" }, { name: "readme.md" }, { name: "release/notes.md" }],
      },
    ])
  })

  test("перенос: та же структура, права и ссылки; .claude/ → .buffcode/ только для перенесённого; повтор — «уже было»", async () => {
    await using h = await home("machine")
    const project = open(h)
    const root = project.directory
    await links(root, h)
    const before = await checksums(h.home)
    const scanned = await HarnessImport.scanProject(h.env(), project)
    const offer = HarnessImport.offerOf(scanned, "unanswered")
    const picked = new Set([...keys(offer, "claudeFiles"), ...keys(offer, "commands")])
    const result = await HarnessImport.apply(deps(h), scanned, picked)
    expect(result.groups.find((item) => item.kind === "claudeFiles")).toEqual({
      kind: "claudeFiles",
      moved: 7,
      already: 0,
      skipped: [{ name: "shared.sh", reason: OUTSIDE }],
    })
    const own = path.join(root, ".buffcode")
    const mode = async (file: string) => (await stat(file)).mode & 0o777
    const copied = await mode(path.join(own, "scripts", "check.sh"))
    expect(copied & 0o111).toBe(0o111)
    expect(copied).toBe(await mode(path.join(root, ".claude", "scripts", "check.sh")))
    expect(await readlink(path.join(own, "workflows", "readme.md"))).toBe("../../README.md")
    expect(await readFile(path.join(own, "workflows", "release", "notes.md"), "utf8")).toBe(
      "# Release notes\n\nList what changed since the last tag.\n",
    )
    expect(await readFile(path.join(own, "workflows", "deploy.md"), "utf8")).toBe(
      "# Deploy\n\nRun `.buffcode/scripts/check.sh` first, then follow .buffcode/workflows/release/notes.md.\n" +
        "My own helper stays at ~/.claude/scripts/mine.sh; .buffcode/settings.json is not ours to move.\n",
    )
    expect(await readFile(path.join(own, "commands", "migrate.md"), "utf8")).toContain(
      "Check the schema first with .buffcode/scripts/check.sh.",
    )
    // Игнорируемое git и настройки — тоже: что человек настроил, то и переносится.
    expect(await lstat(path.join(own, "notes.private.md")).catch(() => undefined)).toBeDefined()
    expect(await readFile(path.join(own, "settings.json"), "utf8")).toBe(
      await readFile(path.join(root, ".claude", "settings.json"), "utf8"),
    )
    expect(await lstat(path.join(own, "worktrees")).catch(() => undefined)).toBeUndefined()
    // Источник — как был: новое только в .buffcode/.
    const after = await checksums(h.home)
    const changed = Object.keys(after).filter((file) => after[file] !== before[file])
    expect(changed.every((file) => file.startsWith("work/shop-api/.buffcode/"))).toBe(true)

    const again = await HarnessImport.scanProject(h.env(), project)
    expect(view(group(HarnessImport.offerOf(again, "unanswered"), "claudeFiles"))[4]).toMatchObject({
      name: "workflows",
      state: "exists",
    })
    const repeat = await HarnessImport.apply(deps(h), again, picked)
    expect(repeat.groups.find((item) => item.kind === "claudeFiles")).toMatchObject({ moved: 0, already: 7 })
  })

  test("ссылка правится только на перенесённое; файл, что уже есть в .buffcode/, не перезаписывается", async () => {
    await using h = await home("machine")
    const project = open(h)
    const root = project.directory
    await mkdir(path.join(root, ".buffcode", "workflows", "release"), { recursive: true })
    await writeFile(path.join(root, ".buffcode", "workflows", "release", "notes.md"), "ours\n")
    const scanned = await HarnessImport.scanProject(h.env(), project)
    const offer = HarnessImport.offerOf(scanned, "unanswered")
    expect(view(group(offer, "claudeFiles"))[4]).toEqual({
      name: "workflows",
      detail: ".claude/workflows",
      children: [{ name: "deploy.md" }, { name: "release/notes.md", state: "exists" }],
    })
    const result = await HarnessImport.apply(
      deps(h),
      scanned,
      new Set(["claudeFiles/claude:workflows/claude:deploy.md"]),
    )
    expect(result.groups.find((item) => item.kind === "claudeFiles")).toMatchObject({ moved: 1, already: 1 })
    expect(await readFile(path.join(root, ".buffcode", "workflows", "release", "notes.md"), "utf8")).toBe("ours\n")
    // Скрипты не переносились — ссылка на них осталась; заметки не перенесены этим переносом — тоже.
    expect(await readFile(path.join(root, ".buffcode", "workflows", "deploy.md"), "utf8")).toStartWith(
      "# Deploy\n\nRun `.claude/scripts/check.sh` first, then follow .claude/workflows/release/notes.md.\n",
    )
  })
})

describe("инструкции Claude Code рядом с AGENTS.md (#1138)", () => {
  test("спрятанные AGENTS.md — импортом в .buff/AGENTS.md своей папки; читаются без разрешения; повтор — «уже работает»", async () => {
    await using h = await home("machine")
    const project = open(h)
    const root = project.directory
    const scanned = await HarnessImport.scanProject(h.env(), project)
    const offer = HarnessImport.offerOf(scanned, "unanswered")
    expect(view(group(offer, "claudeInstructions"))).toEqual([
      { name: "CLAUDE.md", detail: ".buff/AGENTS.md" },
      { name: "services/billing/CLAUDE.md", detail: "services/billing/.buff/AGENTS.md" },
    ])
    expect(view(group(offer, "works"))).toEqual([
      { name: "AGENTS.md" },
      { name: ".claude/rules", detail: "files: 1" },
      { name: ".claude/skills", detail: "skills: 1" },
    ])
    const agents = await readFile(path.join(root, "AGENTS.md"), "utf8")
    const result = await HarnessImport.apply(deps(h), scanned, new Set(keys(offer, "claudeInstructions")))
    expect(result.groups.find((item) => item.kind === "claudeInstructions")).toMatchObject({ moved: 2, already: 0 })
    expect(await readFile(path.join(root, ".buff", "AGENTS.md"), "utf8")).toBe("@../CLAUDE.md\n")
    expect(await readFile(path.join(root, "services", "billing", ".buff", "AGENTS.md"), "utf8")).toBe("@../CLAUDE.md\n")
    expect(await readFile(path.join(root, "AGENTS.md"), "utf8")).toBe(agents)

    // Как Buff Code читает проект: .buff/AGENTS.md — свой файл, CLAUDE.md приходит его импортом.
    const own = path.join(root, ".buff", "AGENTS.md")
    const exists = new Set([path.join(root, "AGENTS.md"), own, path.join(root, "CLAUDE.md")])
    expect(InstructionFiles.select(InstructionFiles.inDirectory(root), exists, "fallback").map((c) => c.path)).toEqual([
      path.join(root, "AGENTS.md"),
      own,
    ])
    const loaded = await InstructionExtras.withImports(
      [{ path: own, real: own, content: "@../CLAUDE.md\n", scope: "project" }],
      { settings: InstructionFiles.settings([]), home: h.home, project: root, approved: false },
    )
    expect(loaded.external).toEqual([])
    expect(loaded.files.map((file) => file.content)).toContain("shop-api rules\n")

    const again = HarnessImport.offerOf(await HarnessImport.scanProject(h.env(), project), "unanswered")
    expect(group(again, "claudeInstructions")).toEqual([])
    expect(view(group(again, "works")).slice(0, 3)).toEqual([
      { name: "CLAUDE.md" },
      { name: "services/billing/CLAUDE.md", detail: "read when work reaches this folder" },
      { name: "AGENTS.md" },
    ])
  })

  test("без AGENTS.md — «уже работает» с путями, вложенные тоже; такой же, как AGENTS.md, — не предлагается", async () => {
    await using h = await home("machine")
    const project = open(h, "data-pipeline")
    const offer = HarnessImport.offerOf(await HarnessImport.scanProject(h.env(), project), "unanswered")
    expect(group(offer, "claudeInstructions")).toEqual([])
    expect(view(group(offer, "works"))).toEqual([
      { name: "CLAUDE.md" },
      { name: "etl/CLAUDE.md", detail: "read when work reaches this folder" },
    ])

    await writeFile(
      path.join(project.directory, "AGENTS.md"),
      await readFile(path.join(project.directory, "CLAUDE.md")),
    )
    const twin = HarnessImport.offerOf(await HarnessImport.scanProject(h.env(), project), "unanswered")
    expect(view(group(twin, "claudeInstructions"))).toEqual([{ name: "etl/CLAUDE.md", detail: "etl/.buff/AGENTS.md" }])
    expect(view(group(twin, "works")).map((item) => (item as { name: string }).name)).toEqual([
      "CLAUDE.md",
      "AGENTS.md",
    ])
  })

  test("зависимости, кэши и окружения не обходятся: их CLAUDE.md — чужих пакетов", async () => {
    await using h = await home("machine")
    const root = path.join(h.home, "work", "tools")
    const put = async (rel: string) => {
      await mkdir(path.join(root, rel), { recursive: true })
      await writeFile(path.join(root, rel, "CLAUDE.md"), "x\n")
    }
    await mkdir(root, { recursive: true })
    await writeFile(path.join(root, "AGENTS.md"), "tools agents\n")
    for (const rel of ["node_modules/pkg", "env/lib/pkg", "__pycache__", "vendor/lib", "src"]) await put(rel)
    await writeFile(path.join(root, "env", "pyvenv.cfg"), "home = /usr/bin\n")
    const project = { id: "folder:" + root, name: "tools", directory: root, canonical: root, folder: true }
    const offer = HarnessImport.offerOf(await HarnessImport.scanProject(h.env(), project), "unanswered")
    expect(view(group(offer, "claudeInstructions"))).toEqual([{ name: "src/CLAUDE.md", detail: "src/.buff/AGENTS.md" }])
  })

  test("папка не в git с вложенным репозиторием: инструкции предлагаются по всей папке", async () => {
    await using h = await home("machine")
    const root = path.join(h.home, "work", "workspace")
    const nested = path.join(root, "service")
    await mkdir(path.join(root, "notes"), { recursive: true })
    await mkdir(nested, { recursive: true })
    git(nested, "init", "-q")
    await writeFile(path.join(root, "AGENTS.md"), "workspace agents\n")
    await writeFile(path.join(root, "notes", "CLAUDE.md"), "notes rules\n")
    await writeFile(path.join(nested, "AGENTS.md"), "service agents\n")
    await writeFile(path.join(nested, "CLAUDE.md"), "service rules\n")
    const project = { id: "folder:" + root, name: "workspace", directory: root, canonical: root, folder: true }
    const offer = HarnessImport.offerOf(await HarnessImport.scanProject(h.env(), project), "unanswered")
    expect(view(group(offer, "claudeInstructions"))).toEqual([
      { name: "notes/CLAUDE.md", detail: "notes/.buff/AGENTS.md" },
      { name: "service/CLAUDE.md", detail: "service/.buff/AGENTS.md" },
    ])
  })
})

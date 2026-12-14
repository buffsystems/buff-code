// Buff (#1138): перенос отмеченного. Всё, кроме чатов, переносится сразу; чаты отдаются фоновому
// переносу. Перед записью каждый элемент проверяется заново: появилось у Buff Code такое же — «уже
// было», не перезапись. Новые файлы пишутся только если их нет (`wx`), файлы настроек правятся
// одной записью сервера, остальное в них не трогается.
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { BuffMcpFile } from "../mcp-file.js"
import * as Ledger from "./ledger.js"
import { addNotes } from "./memory.js"
import { leaves, type Action, type Entry, type Env, type Scanned } from "./model.js"
import { samePath } from "./homes.js"
import { isFile, text } from "./read.js"
import { customTaken, serversIn, serverTaken } from "./targets.js"
import { copy, movedPaths, rewriter } from "./claude-files.js"
import { InstructionImports } from "../../instructions/imports.js"

export interface Deps {
  env: Env
  /** Папку — проектом Buff Code. */
  resolveProject(directory: string): Promise<void>
}

type Outcome = { moved: true } | { already: true } | { skipped: string }

export interface Applied {
  groups: BuffHarnessImport.ResultGroup[]
  /** Отмеченные чаты — для фонового переноса. */
  chats: Extract<Action, { do: "chat" }>[]
  /** Чаты, перенесённые раньше, и не прочитанные: с них фоновый перенос начинает итог. */
  chatsBefore: { already: number; skipped: BuffHarnessImport.Skip[] }
  /** Изменились файлы настроек: ядру перечитать. */
  configChanged: boolean
}

async function writeNew(file: string, content: string): Promise<boolean> {
  await mkdir(path.dirname(file), { recursive: true })
  try {
    await writeFile(file, content, { flag: "wx" })
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false
    throw err
  }
}

/** Ссылки на .claude/ в переносимом тексте — на то, что переносится в .buffcode/. */
type Rewrite = (text: string) => string

async function run(deps: Deps, action: Exclude<Action, { do: "chat" }>, rewrite: Rewrite): Promise<Outcome> {
  const { env } = deps
  switch (action.do) {
    case "mcp": {
      const taken = await serversIn(action.file)
      if (!taken) return { skipped: env.t("Buff Code’s settings file has a markup error") }
      if (serverTaken(taken, action.name)) return { already: true }
      await mkdir(path.dirname(action.file), { recursive: true })
      const before = (await text(action.file)) ?? ""
      await writeFile(action.file, BuffMcpFile.withServer(before, action.name, action.config))
      return { moved: true }
    }
    case "custom": {
      if (await customTaken(action.root, action.custom.kind, action.custom.id)) return { already: true }
      return (await writeNew(path.join(action.root, action.custom.file), rewrite(action.custom.content)))
        ? { moved: true }
        : { already: true }
    }
    case "instructions": {
      if (await isFile(action.to)) return { already: true }
      const own = await readFile(action.from, "utf8")
      const content = action.imports ? `${own}${own.endsWith("\n") ? "" : "\n"}\n${action.imports}\n` : own
      return (await writeNew(action.to, content)) ? { moved: true } : { already: true }
    }
    case "file":
      return (await copy(action, rewrite)) ? { moved: true } : { already: true }
    case "import": {
      const before = (await text(action.file)) ?? ""
      if (InstructionImports.references(before, action.file, env.homes.home).includes(action.target))
        return { already: true }
      await mkdir(path.dirname(action.file), { recursive: true })
      const gap = before ? (before.endsWith("\n") ? "\n" : "\n\n") : ""
      await writeFile(action.file, `${before}${gap}${action.line}\n`)
      return { moved: true }
    }
    case "memory": {
      const { added } = await addNotes(action.place, action.notes)
      return added ? { moved: true } : { already: true }
    }
    case "project": {
      if ((await env.projects()).some((project) => samePath(project.canonical, action.directory)))
        return { already: true }
      await deps.resolveProject(action.directory)
      return { moved: true }
    }
  }
}

const target = (action: Action): string => {
  switch (action.do) {
    case "mcp":
      return `${action.file}#${action.name}`
    case "custom":
      return path.join(action.root, action.custom.file)
    case "instructions":
    case "file":
      return action.to
    case "import":
      return action.file
    case "memory":
      return action.place.dir
    case "project":
      return action.directory
    case "chat":
      return action.directory
  }
}

/** Перенести отмеченные ключи `picked` из найденного `scanned`. */
export async function apply(deps: Deps, scanned: Scanned, picked: ReadonlySet<string>): Promise<Applied> {
  const groups: BuffHarnessImport.ResultGroup[] = []
  const chats: Applied["chats"] = []
  const chatsBefore: Applied["chatsBefore"] = { already: 0, skipped: [] }
  let configChanged = false
  const files = scanned.groups.filter((group) => group.kind === "claudeFiles").flatMap((group) => leaves(group.entries))
  const rewrite = rewriter(
    movedPaths(
      files.flatMap((entry) =>
        !entry.state && picked.has(entry.key) && entry.action?.do === "file" ? [entry.action.rel] : [],
      ),
    ),
  )
  for (const group of scanned.groups) {
    if (group.kind === "works") continue
    let moved = 0
    let already = 0
    const skipped: BuffHarnessImport.Skip[] = []
    const notes: BuffHarnessImport.Skip[] = []
    const all = [...group.entries.filter((entry) => entry.children && entry.state), ...leaves(group.entries)]
    for (const entry of all as Entry[]) {
      if (entry.state === "exists") {
        if (entry.children) already += entry.children.length
        else already++
        continue
      }
      if (entry.state === "unreadable" || entry.state === "excluded") {
        skipped.push({ name: entry.name, reason: entry.reason ?? "" })
        continue
      }
      if (!picked.has(entry.key) || !entry.action) continue
      if (entry.action.do === "chat") {
        chats.push(entry.action)
        continue
      }
      const outcome = await run(deps, entry.action, rewrite).catch(
        (err: unknown): Outcome => ({ skipped: err instanceof Error ? err.message : String(err) }),
      )
      if ("skipped" in outcome) skipped.push({ name: entry.name, reason: outcome.skipped })
      else if ("already" in outcome) already++
      else {
        moved++
        if (entry.action.do === "mcp" || entry.action.do === "custom") configChanged = true
        for (const note of entry.notes ?? []) notes.push({ name: entry.name, reason: note })
        const action = entry.action
        await Ledger.write(deps.env.buff.data, (ledger) => {
          ledger.items[`${entry.origin ?? ""}#${entry.name}`] = { target: target(action), at: deps.env.now() }
        })
      }
    }
    if (group.kind === "chats") Object.assign(chatsBefore, { already, skipped })
    else groups.push({ kind: group.kind, moved, already, skipped, ...(notes.length ? { notes } : {}) })
  }
  return { groups, chats, chatsBefore, configChanged }
}

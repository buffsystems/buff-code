// Buff (#1138): куда в Buff Code ложится перенесённое и что там уже есть. Файл настроек для
// серверов MCP — тот, что уже есть в каталоге (как его выбирает и окно), иначе новый: у
// пользователя и в личной папке проекта — `buffcode.jsonc`, в проекте — `.buffcode/buffcode.json`.
import path from "node:path"
import { BuffMcp } from "@opencode/schema/buff-mcp"
import { BuffNames } from "@opencode/schema/buff-names"
import { BuffMcpFile } from "../mcp-file.js"
import { BuffProjectDir } from "../project-dir.js"
import { isFile, text } from "./read.js"

async function existing(dir: string): Promise<string | undefined> {
  let found: string | undefined
  for (const name of BuffNames.CONFIG_FILES) if (await isFile(path.join(dir, name))) found = path.join(dir, name)
  return found
}

/** Файл настроек пользователя (`config`) или личной папки проекта. */
export async function userConfigFile(dir: string): Promise<string> {
  return (await existing(dir)) ?? path.join(dir, BuffNames.USER_CONFIG_FILE)
}

/** Файл настроек проекта: в `.buffcode/`, в корне — если он уже там; нового — `.buffcode/buffcode.json`. */
export async function projectConfigFile(root: string): Promise<string> {
  const own = BuffProjectDir.of(root)
  return (await existing(own)) ?? (await existing(root)) ?? path.join(own, BuffNames.PROJECT_CONFIG_FILE)
}

/** Серверы, уже записанные в файле; файл с ошибкой разметки — `undefined`: писать в него нельзя. */
export async function serversIn(file: string): Promise<ReadonlySet<string> | undefined> {
  try {
    return new Set(Object.keys(BuffMcpFile.servers((await text(file)) ?? "")))
  } catch {
    return undefined
  }
}

/** Сервер с таким именем у Buff Code уже есть: в файле или встроенный. */
export const serverTaken = (servers: ReadonlySet<string>, name: string): boolean =>
  servers.has(name) || (BuffMcp.BUILTIN as readonly string[]).includes(name)

/** Команда или агент с таким именем уже лежит в каталоге настроек (в любом из его каталогов). */
export async function customTaken(root: string, kind: "command" | "agent", id: string): Promise<boolean> {
  const dirs = kind === "command" ? ["commands", "command"] : ["agents", "agent"]
  for (const dir of dirs) if (await isFile(path.join(root, dir, `${id}.md`))) return true
  return false
}

/** Личная папка проекта (#951): настройки «только у меня, только в этом проекте», вне репозитория. */
export const personalDir = (config: string, projectID: string): string =>
  path.join(config, BuffNames.PERSONAL_PROJECTS_DIR, projectID)

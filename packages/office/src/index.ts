export * as Office from "./index.js"

/// <reference path="./markdown.d.ts" />
import type { OfficeServer } from "./server.js"
import excelSkill from "./excel/SKILL.md" with { type: "text" }
import powerpointSkill from "./powerpoint/SKILL.md" with { type: "text" }
import wordSkill from "./word/SKILL.md" with { type: "text" }

/** Приложения Office, у каждого — свой MCP-сервер (#1118). */
export const APPS = ["word", "excel", "powerpoint"] as const
export type AppName = (typeof APPS)[number]

const loaders: Record<AppName, () => Promise<OfficeServer.App>> = {
  word: () => import("./word/index.js").then((module) => module.app),
  excel: () => import("./excel/index.js").then((module) => module.app),
  powerpoint: () => import("./powerpoint/index.js").then((module) => module.app),
}

/** Навык приложения — SKILL.md с шапкой (имя, описание) и инструкцией для модели. */
export const skills: Record<AppName, string> = { word: wordSkill, excel: excelSkill, powerpoint: powerpointSkill }

export function isApp(name: string | undefined): name is AppName {
  return APPS.includes(name as AppName)
}

/** Запустить MCP-сервер приложения на stdio; библиотеки грузятся только здесь. */
export async function serve(name: AppName): Promise<void> {
  const [{ OfficeServer }, app] = await Promise.all([import("./server.js"), loaders[name]()])
  await OfficeServer.serve(app)
}

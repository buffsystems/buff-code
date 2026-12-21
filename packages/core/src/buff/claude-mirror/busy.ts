// Buff (autonomous-dev/cloud-front#1198): над какими диалогами Claude Code работает прямо сейчас.
//
// Claude Code сам ведёт запись о каждом своём запущенном процессе — `<его дом>/sessions/<pid>.json`:
// номер диалога (`sessionId`) и состояние (`status`: `busy`, пока идёт ход). Это то же, что он
// отвечает на `claude agents --json`, только без запуска процесса на каждый вопрос. Запись
// процесса, которого уже нет (упал, не убрав её), не считается. Прочие файлы каталога не читаются.
export * as ClaudeMirrorBusy from "./busy.js"

import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

export const directory = (claudeHome: string) => path.join(claudeHome, "sessions")

/** Жив ли процесс: сигнал 0 ничего не шлёт, только проверяет. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Процесс есть, но не наш (EPERM) — жив.
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** Диалоги в работе — из содержимого записей. */
export function of(files: readonly string[], isAlive: (pid: number) => boolean = alive): Set<string> {
  const busy = new Set<string>()
  for (const text of files) {
    let record: unknown
    try {
      record = JSON.parse(text)
    } catch {
      continue
    }
    if (typeof record !== "object" || record === null) continue
    const { pid, sessionId, status } = record as { pid?: unknown; sessionId?: unknown; status?: unknown }
    if (typeof pid !== "number" || typeof sessionId !== "string" || status !== "busy") continue
    if (isAlive(pid)) busy.add(sessionId)
  }
  return busy
}

export async function read(claudeHome: string, isAlive: (pid: number) => boolean = alive): Promise<Set<string>> {
  const dir = directory(claudeHome)
  const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => /^\d+\.json$/.test(name))
  const files = await Promise.all(names.map((name) => readFile(path.join(dir, name), "utf8").catch(() => "")))
  return of(files, isAlive)
}

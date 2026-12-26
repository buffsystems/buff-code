// Buff (autonomous-dev/cloud-front#1198): над какими диалогами Claude Code работает прямо сейчас.
//
// Claude Code сам ведёт запись о каждом своём запущенном процессе — `<его дом>/sessions/<pid>.json`:
// номер диалога (`sessionId`) и состояние (`status`: `busy`, пока идёт ход; `waiting`, когда ход встал
// на запросе разрешения или вопросе человеку, #1232). Это то же, что он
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

/** Ход идёт сам — или стоит, пока человек не ответит в Claude Code (#1232). */
export type State = "busy" | "waiting"
export type Dialogs = ReadonlyMap<string, State>

/** Диалоги, чей ход не закончен, — из содержимого записей. */
export function of(files: readonly string[], isAlive: (pid: number) => boolean = alive): Dialogs {
  const dialogs = new Map<string, State>()
  for (const text of files) {
    let record: unknown
    try {
      record = JSON.parse(text)
    } catch {
      continue
    }
    if (typeof record !== "object" || record === null) continue
    const { pid, sessionId, status } = record as { pid?: unknown; sessionId?: unknown; status?: unknown }
    if (typeof pid !== "number" || typeof sessionId !== "string") continue
    if (status !== "busy" && status !== "waiting") continue
    // Диалог открыт в двух процессах — важнее тот, что ждёт человека.
    if (isAlive(pid) && dialogs.get(sessionId) !== "waiting") dialogs.set(sessionId, status)
  }
  return dialogs
}

/**
 * Содержимое записи. Claude Code переписывает её на месте: прочитанная на полуслове выглядела бы
 * концом хода, поэтому неполная читается ещё раз. Записи нет — процесс её убрал.
 */
async function whole(file: string, attempts = 5): Promise<string> {
  const text = await readFile(file, "utf8").catch(() => undefined)
  if (text === undefined) return ""
  try {
    JSON.parse(text)
    return text
  } catch {
    if (attempts <= 1) return text
    await new Promise((done) => setTimeout(done, 20))
    return whole(file, attempts - 1)
  }
}

export async function read(claudeHome: string, isAlive: (pid: number) => boolean = alive): Promise<Dialogs> {
  const dir = directory(claudeHome)
  const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => /^\d+\.json$/.test(name))
  const files = await Promise.all(names.map((name) => whole(path.join(dir, name))))
  return of(files, isAlive)
}

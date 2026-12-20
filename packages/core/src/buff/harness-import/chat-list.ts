// Buff (#1138): чаты Claude Code и Codex на машине — для предложения. История бывает в гигабайты,
// поэтому файл чата целиком не читается: название, даты и рабочий каталог берёт взгляд разборщика
// (`peek`) по началу и концу файла, а название чата Codex — из его `session_index.jsonl`.
import { readdir, stat } from "node:fs/promises"
import path from "node:path"
import type { ChatRef } from "./chat-seam.js"
import { HarnessChatsClaudeCode, HarnessChatsCodex, type HarnessChatsModel } from "./chats/index.js"

const refOf = async (file: string, peek: HarnessChatsModel.Peek): Promise<ChatRef> => ({
  source: peek.source,
  id: peek.sessionID,
  file,
  title: peek.title?.trim() ?? "",
  ...(peek.created !== undefined ? { created: peek.created } : {}),
  updated: peek.updated ?? (await stat(file)).mtimeMs,
  ...(peek.cwd ? { cwd: peek.cwd } : {}),
})

/** Чаты Claude Code: `<дом>/projects/<каталог>/<номер>.jsonl`; помощники (`subagents/`) — части своих чатов. */
export async function claudeChats(claudeHome: string): Promise<ChatRef[]> {
  const root = path.join(claudeHome, "projects")
  const out: ChatRef[] = []
  for (const dir of (await readdir(root).catch(() => [] as string[])).sort()) {
    const names = await readdir(path.join(root, dir)).catch(() => [] as string[])
    for (const name of names.filter((item) => item.endsWith(".jsonl")).sort()) {
      const file = path.join(root, dir, name)
      if (!(await stat(file).catch(() => undefined))?.size) continue
      const peek = await HarnessChatsClaudeCode.peek(file).catch(() => undefined)
      if (peek && !peek.silent) out.push(await refOf(file, peek))
    }
  }
  return out
}

/** Buff (#1174): один чат Claude Code по его номеру — без обхода всей истории. */
export async function claudeChat(claudeHome: string, sessionID: string): Promise<ChatRef | undefined> {
  if (!/^[0-9a-zA-Z-]+$/.test(sessionID)) return undefined
  const root = path.join(claudeHome, "projects")
  for (const dir of await readdir(root).catch(() => [] as string[])) {
    const file = path.join(root, dir, `${sessionID}.jsonl`)
    if (!(await stat(file).catch(() => undefined))?.size) continue
    const peek = await HarnessChatsClaudeCode.peek(file).catch(() => undefined)
    if (peek) return refOf(file, peek)
  }
  return undefined
}

async function rollouts(dir: string, depth: number): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const out: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const whole = path.join(dir, entry.name)
    if (entry.isDirectory() && depth > 0) out.push(...(await rollouts(whole, depth - 1)))
    else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) out.push(whole)
  }
  return out
}

/** Чаты Codex: `<дом>/sessions/ГГГГ/ММ/ДД/rollout-….jsonl` и убранные в архив. */
export async function codexChats(codexHome: string): Promise<ChatRef[]> {
  const names = await HarnessChatsCodex.titles(path.join(codexHome, "session_index.jsonl")).catch(
    () => new Map<string, string>(),
  )
  const files = [
    ...(await rollouts(path.join(codexHome, "sessions"), 3)),
    ...(await rollouts(path.join(codexHome, "archived_sessions"), 3)),
  ]
  const out: ChatRef[] = []
  const seen = new Set<string>()
  for (const file of files) {
    if (!(await stat(file).catch(() => undefined))?.size) continue
    const peek = await HarnessChatsCodex.peek(file, names).catch(() => undefined)
    if (!peek || seen.has(peek.sessionID)) continue
    seen.add(peek.sessionID)
    out.push(await refOf(file, peek))
  }
  return out
}

// Buff (#1138): чат Claude Code — `~/.claude/projects/<папка>/<id сессии>.jsonl` — чатом Buff Code.
//
// Журнал — дерево записей (`uuid` → `parentUuid`): откат и правка сообщения оставляют старую ветку
// в файле. Живая ветка — цепочка от последней записи к корню; сжатие (`compact_boundary`) рвёт
// `parentUuid`, но хранит `logicalParentUuid` — по нему цепочка идёт дальше, так что ранняя часть
// чата переносится целиком. Параллельные вызовы инструментов пишутся веткой на вызов: ответ модели
// собирается по `message.id`, результат — по `tool_use_id`, так что они не теряются.
//
// Ответ модели в журнале — запись на блок (рассуждение, текст, вызов); блоки одного `message.id` —
// одно сообщение движка. Резюме сжатия (`isCompactSummary`) — сжатием движка: модель, продолжая чат,
// видит резюме и всё после него, как видела в Claude Code. Служебные вставки (уведомления фоновых
// задач, напоминания) — синтетическими сообщениями: модель их видела, в ленте они — строкой.
// Записи-побочки (`isSidechain`) и журналы подагентов (`<id>/subagents/*.jsonl`) не переносятся:
// модель основной ветки видела только итог подагента — он есть в результате вызова `Agent`.
//
// Читается по строке; в памяти — только то, что уйдёт в чат, и ссылки `uuid` → родитель.
import path from "node:path"
import type { Content } from "@opencode/schema/tool"
import { edges, lines, parse } from "./lines.js"
import { draft, type Assistant, type Draftbook } from "./draft.js"
import {
  dedupKey,
  epoch,
  firstLine,
  isRecord,
  noStats,
  skip,
  str,
  type Converted,
  type InlineFile,
  type Options,
  type Peek,
  type Stats,
} from "./model.js"
import { claudeTool } from "./tools.js"

type Entry =
  | { kind: "assistant"; id: string; model: string; time: number; blocks: Record<string, unknown>[] }
  | { kind: "user"; time: number; text: string; files: InlineFile[] }
  | { kind: "synthetic"; time: number; text: string; description: string }
  | { kind: "results"; time: number; results: { id: string; content: Content[]; error: boolean }[] }
  | { kind: "compact"; time: number; text: string }
  | { kind: "boundary"; reason: "auto" | "manual" }

/** Записи, которые разбираются; у прочих (`api-request`, `mode`, …) нет места в чате. */
const READ = new Set(["user", "assistant", "system", "attachment", "progress", "ai-title", "custom-title", "summary"])

/** Id сессии — имя файла. */
export const sessionOf = (file: string) => path.basename(file, ".jsonl")

/** Журнал подагента, а не чат: `<сессия>/subagents/agent-*.jsonl`. */
export const isSubagent = (file: string) => path.basename(path.dirname(file)) === "subagents"

export async function convert(file: string, options: Options): Promise<Converted> {
  const stats: Stats = noStats()
  const links = new Map<string, string | undefined>()
  const entries = new Map<string, Entry>()
  let last: string | undefined
  let cwd: string | undefined
  let created: number | undefined
  const titles: { custom?: string; ai?: string; summary?: string } = {}

  for await (const line of lines(file)) {
    stats.records++
    const head = /^\{"type":"([^"]+)"/.exec(line.text.slice(0, 80))
    if (head && !READ.has(head[1]!)) {
      skip(stats, head[1]!)
      continue
    }
    const r = parse(line.text)
    if (!r) {
      if (line.terminated) stats.errors++
      else stats.truncated = true
      continue
    }
    const type = str(r.type)
    if (type === "custom-title") titles.custom = str(r.customTitle) || titles.custom
    else if (type === "ai-title") titles.ai = str(r.aiTitle) || titles.ai
    else if (type === "summary") titles.summary = str(r.summary) || titles.summary
    if (type === "custom-title" || type === "ai-title" || type === "summary") continue
    if (r.isSidechain === true) {
      skip(stats, "sidechain")
      continue
    }
    const uuid = str(r.uuid)
    if (!uuid) {
      skip(stats, type || "unknown")
      continue
    }
    // Сжатие старых версий не хранит `logicalParentUuid`: цепочка идёт к записи перед ним.
    const boundary = type === "system" && r.subtype === "compact_boundary"
    links.set(uuid, str(r.parentUuid) || str(r.logicalParentUuid) || (boundary ? last : undefined))
    last = uuid
    stats.version = str(r.version) || stats.version
    cwd = str(r.cwd) || cwd
    const time = epoch(r.timestamp) ?? created ?? 0
    if (created === undefined && time) created = time
    const entry = entryOf(type, r, time, stats)
    if (entry) entries.set(uuid, entry)
  }

  const kept = live(links, entries, last)
  const book = draft("claude", stats)
  let reason: "auto" | "manual" = "auto"
  const assistants = new Map<string, Assistant>()
  for (const [uuid, entry] of entries) {
    if (!kept.has(uuid)) {
      skip(stats, "branch")
      continue
    }
    if (entry.kind === "boundary") reason = entry.reason
    else if (entry.kind === "compact") book.compaction(entry.text, reason, entry.time)
    else if (entry.kind === "user") book.user(entry.text, entry.files, entry.time)
    else if (entry.kind === "synthetic") book.synthetic(entry.text, entry.description, entry.time)
    else if (entry.kind === "results")
      for (const res of entry.results) book.result(res.id, { content: res.content, error: res.error, time: entry.time })
    else {
      const message = assistants.get(entry.id) ?? book.assistant(entry.model, entry.time)
      assistants.set(entry.id, message)
      for (const block of entry.blocks) assistantBlock(book, message, block, entry.time)
    }
  }
  const sessionID = sessionOf(file)
  // Buff (#1174): чат можно продолжить самим Claude Code — ответвлением его сессии от последнего
  // ответа живой ветки; сама сессия остаётся как была.
  book.resume({ session: sessionID, ...resumeAt(links, entries, last) })
  return book.build({
    sessionID,
    title: titles.custom || titles.ai || titles.summary,
    cwd,
    created,
    options,
  })
}

/** Последний ответ модели живой ветки: до него Claude Code и поднимет сессию. */
function resumeAt(links: Map<string, string | undefined>, entries: Map<string, Entry>, leaf: string | undefined) {
  const seen = new Set<string>()
  for (let at = leaf; at && !seen.has(at); at = links.get(at)) {
    seen.add(at)
    if (entries.get(at)?.kind === "assistant") return { uuid: at }
  }
  return {}
}

/**
 * Живая ветка: цепочка от последней записи к корню, ответы модели того же `message.id`, что в ней
 * (параллельные вызовы — соседние ветки), и результаты их вызовов.
 */
function live(links: Map<string, string | undefined>, entries: Map<string, Entry>, leaf: string | undefined) {
  const kept = new Set<string>()
  for (let at = leaf; at && !kept.has(at); at = links.get(at)) kept.add(at)
  const messages = new Set<string>()
  for (const uuid of kept) {
    const e = entries.get(uuid)
    if (e?.kind === "assistant") messages.add(e.id)
  }
  const calls = new Set<string>()
  for (const [uuid, e] of entries) {
    if (e.kind !== "assistant" || !messages.has(e.id)) continue
    kept.add(uuid)
    for (const b of e.blocks) if (b.type === "tool_use" || b.type === "server_tool_use") calls.add(str(b.id))
  }
  for (const [uuid, e] of entries)
    if (e.kind === "results" && e.results.some((res) => calls.has(res.id))) kept.add(uuid)
  return kept
}

function entryOf(type: string, r: Record<string, unknown>, time: number, stats: Stats): Entry | undefined {
  if (type === "assistant") {
    const message = isRecord(r.message) ? r.message : {}
    if (r.isApiErrorMessage === true || message.model === "<synthetic>") {
      skip(stats, "assistant/api-error")
      return undefined
    }
    const blocks = Array.isArray(message.content) ? message.content.filter(isRecord) : []
    return { kind: "assistant", id: str(message.id) || str(r.uuid), model: str(message.model), time, blocks }
  }
  if (type === "user") return userEntry(r, time, stats)
  if (type === "system") {
    const subtype = str(r.subtype)
    if (subtype === "compact_boundary") {
      const meta = isRecord(r.compactMetadata) ? r.compactMetadata : {}
      return { kind: "boundary", reason: meta.trigger === "manual" ? "manual" : "auto" }
    }
    skip(stats, `system/${subtype || "?"}`)
    return undefined
  }
  if (type === "attachment") {
    const a = isRecord(r.attachment) ? r.attachment : {}
    const origin = isRecord(a.origin) ? a.origin : {}
    // Слова человека, отправленные, пока модель работала.
    if (
      a.type === "queued_command" &&
      (a.commandMode ?? "prompt") === "prompt" &&
      (origin.kind ?? "human") === "human"
    ) {
      const text = str(a.prompt)
      if (text.trim()) return { kind: "user", time, text, files: [] }
    }
    skip(stats, `attachment/${str(a.type) || "?"}`)
    return undefined
  }
  skip(stats, type || "unknown")
  return undefined
}

function userEntry(r: Record<string, unknown>, time: number, stats: Stats): Entry | undefined {
  const message = isRecord(r.message) ? r.message : {}
  const content = message.content
  const blocks = Array.isArray(content) ? content.filter(isRecord) : []
  const text =
    typeof content === "string"
      ? content
      : blocks
          .filter((b) => b.type === "text")
          .map((b) => str(b.text))
          .join("\n\n")
  if (r.isCompactSummary === true) return { kind: "compact", time, text }
  const results = blocks.filter((b) => b.type === "tool_result")
  if (results.length)
    return {
      kind: "results",
      time,
      results: results.map((b) => ({
        id: str(b.tool_use_id),
        content: resultContent(b.content),
        error: b.is_error === true,
      })),
    }
  const files = blocks.flatMap((b) => fileOf(b) ?? [])
  const trimmed = text.trimStart()
  if (trimmed.startsWith("<local-command-caveat>")) return void skip(stats, "user/command-caveat")
  if (trimmed.startsWith("<command-name>")) return void skip(stats, "user/command")
  if (/^<local-command-std(out|err)>/.test(trimmed)) return void skip(stats, "user/command-output")
  if (files.length) return { kind: "user", time, text, files }
  if (r.isMeta === true || trimmed.startsWith("<") || trimmed.startsWith("[Request interrupted"))
    return { kind: "synthetic", time, text, description: noticeOf(trimmed) }
  return { kind: "user", time, text, files }
}

/** Строка уведомления в ленте: `<summary>` фоновой задачи или первая строка без разметки. */
function noticeOf(text: string): string {
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1]
  return firstLine(summary ?? text.replace(/<[^>]+>/g, " ")) ?? "Claude Code"
}

function fileOf(block: Record<string, unknown>): InlineFile | undefined {
  if (block.type !== "image" && block.type !== "document") return undefined
  const source = isRecord(block.source) ? block.source : {}
  if (source.type !== "base64" || !str(source.data)) return undefined
  return { mime: str(source.media_type) || "application/octet-stream", data: str(source.data) }
}

export function resultContent(content: unknown): Content[] {
  if (typeof content === "string") return [{ type: "text", text: content }]
  if (!Array.isArray(content)) return []
  return content.filter(isRecord).flatMap((b): Content[] => {
    if (b.type === "text") return [{ type: "text", text: str(b.text) }]
    const file = fileOf(b)
    if (file) return [{ type: "file", uri: `data:${file.mime};base64,${file.data}`, mime: file.mime }]
    if (b.type === "tool_reference") return [{ type: "text", text: `Tool loaded: ${str(b.tool_name)}` }]
    return [{ type: "text", text: JSON.stringify(b) }]
  })
}

function assistantBlock(book: Draftbook, message: Assistant, block: Record<string, unknown>, time: number) {
  if (block.type === "text") book.text(message, str(block.text), time)
  else if (block.type === "thinking") book.reasoning(message, str(block.thinking), time)
  else if (block.type === "tool_use" || block.type === "server_tool_use") {
    const raw = str(block.name)
    const mapped = claudeTool(raw, isRecord(block.input) ? block.input : {})
    book.tool(message, {
      id: str(block.id),
      name: mapped.name,
      input: mapped.input,
      ...(mapped.name !== raw ? { original: raw } : {}),
      time,
    })
  } else if (block.type === "web_search_tool_result") {
    const results = Array.isArray(block.content) ? block.content.filter(isRecord) : []
    const text = results.map((x) => `${str(x.title)} — ${str(x.url)}`).join("\n")
    book.result(str(block.tool_use_id), { content: [{ type: "text", text }], time })
  }
}

/** Взгляд на чат по началу и концу файла: название, первые слова, даты, каталог. */
const HEAD = 256 * 1024

export async function peek(file: string): Promise<Peek> {
  const { head, tail, size } = await edges(file, HEAD, 256 * 1024)
  const sessionID = sessionOf(file)
  let cwd: string | undefined
  let created: number | undefined
  let prompt: string | undefined
  let entrypoint: string | undefined
  let talk = false
  for (const text of head) {
    const r = parse(text)
    if (!r) continue
    entrypoint ??= str(r.entrypoint) || undefined
    talk ||= r.type === "assistant" || (r.type === "user" && r.isMeta !== true)
    cwd ??= str(r.cwd) || undefined
    created ??= r.type === "user" || r.type === "assistant" ? epoch(r.timestamp) : undefined
    if (prompt === undefined && r.type === "user" && r.isMeta !== true && r.isSidechain !== true) {
      const entry = userEntry(r, 0, noStats())
      if (entry?.kind === "user") prompt = firstLine(entry.text)
    }
  }
  let updated: number | undefined
  const titles: { custom?: string; ai?: string; summary?: string } = {}
  for (const text of tail) {
    const r = parse(text)
    if (!r) continue
    updated = epoch(r.timestamp) ?? updated
    if (r.type === "custom-title") titles.custom = str(r.customTitle) || titles.custom
    if (r.type === "ai-title") titles.ai = str(r.aiTitle) || titles.ai
    if (r.type === "summary") titles.summary = str(r.summary) || titles.summary
    cwd ??= str(r.cwd) || undefined
  }
  const title = titles.custom || titles.ai || titles.summary || prompt
  return {
    source: "claude",
    key: dedupKey("claude", sessionID),
    sessionID,
    ...(title ? { title } : {}),
    ...(prompt ? { prompt } : {}),
    ...(cwd ? { cwd } : {}),
    ...(created ? { created } : {}),
    ...((updated ?? created) ? { updated: updated ?? created } : {}),
    size,
    ...(entrypoint ? { entrypoint } : {}),
    // Весь файл — в начале, если он не больше окна начала.
    ...(!talk && size <= HEAD ? { silent: true as const } : {}),
  }
}

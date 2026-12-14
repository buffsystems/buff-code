// Buff (#1138): чат Codex — `~/.codex/sessions/ГГГГ/ММ/ДД/rollout-<время>-<id>.jsonl` — чатом Buff Code.
//
// Строка журнала — `{timestamp, type, payload}`: `session_meta` (id, каталог, версия), `turn_context`
// (модель хода), `response_item` — то, что видела модель: сообщения, рассуждения, вызовы
// инструментов (`function_call`, `custom_tool_call`, `local_shell_call`) и их результаты по
// `call_id`; `compacted` — сжатие. `event_msg` повторяет те же сообщения для экрана Codex — их не
// берём, иначе сообщения задвоятся. Ранние версии писали элементы ответа без обёртки и первой
// строкой — `{id, timestamp, instructions}`; они читаются так же.
//
// Шаг модели — от её первого элемента до результатов инструментов: что пришло после результатов —
// новое сообщение, как новый запрос к модели. Вставки Codex в роли человека (окружение, AGENTS.md)
// и инструкции разработчика не переносятся: Buff Code даёт модели свои.
import path from "node:path"
import type { Content } from "@opencode/schema/tool"
import { edges, lines, parse } from "./lines.js"
import { draft, type Assistant } from "./draft.js"
import {
  dataUrl,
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
} from "./model.js"
import { codexTool } from "./tools.js"

const ITEMS = new Set([
  "message",
  "reasoning",
  "function_call",
  "function_call_output",
  "custom_tool_call",
  "custom_tool_call_output",
  "local_shell_call",
  "web_search_call",
])

/** Вставки Codex от имени человека: окружение, инструкции проекта. */
const CONTEXT =
  /^\s*(<environment_context>|<user_instructions>|<permissions instructions>|# AGENTS\.md instructions|<INSTRUCTIONS>)/

/** Id сессии из имени файла: `rollout-2026-10-05T13-47-38-<uuid>.jsonl`. */
export const sessionOf = (file: string) =>
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(file)?.[1] ??
  path.basename(file, ".jsonl")

/** Названия чатов из `~/.codex/session_index.jsonl`: id → `thread_name`, последнее побеждает. */
export async function titles(indexFile: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  try {
    for await (const line of lines(indexFile)) {
      const r = parse(line.text)
      if (r && str(r.id) && str(r.thread_name).trim()) out.set(str(r.id), str(r.thread_name).trim())
    }
  } catch {
    // Нет файла — названий нет: берутся первые слова человека.
  }
  return out
}

export async function convert(file: string, options: Options): Promise<Converted> {
  const stats = noStats()
  const book = draft("codex", stats)
  let sessionID: string | undefined
  let cwd: string | undefined
  let created: number | undefined
  let model = ""
  let time = 0
  let step: Assistant | undefined
  // После результатов инструментов следующий элемент модели — уже новый шаг.
  let answered = false
  const assistant = () => {
    if (!step || answered) {
      step = book.assistant(model, time)
      answered = false
    }
    return step
  }

  for await (const line of lines(file)) {
    stats.records++
    const r = parse(line.text)
    if (!r) {
      if (line.terminated) stats.errors++
      else stats.truncated = true
      continue
    }
    time = epoch(r.timestamp) ?? time
    const wrapped = isRecord(r.payload)
    const type = wrapped ? str(r.type) : ITEMS.has(str(r.type)) ? "response_item" : str(r.type)
    const p = wrapped ? (r.payload as Record<string, unknown>) : r
    if (type === "session_meta" || (!type && str(r.id) && r.timestamp !== undefined)) {
      sessionID ??= str(p.id) || undefined
      cwd = str(p.cwd) || cwd
      created ??= epoch(p.timestamp) ?? (time || undefined)
      time ||= created ?? 0
      stats.version = str(p.cli_version) || stats.version
      continue
    }
    if (type === "turn_context") {
      model = str(p.model) || model
      cwd = str(p.cwd) || cwd
      continue
    }
    if (type === "compacted") {
      book.compaction(str(p.message), "auto", time)
      step = undefined
      continue
    }
    if (type !== "response_item") {
      skip(stats, type === "event_msg" ? `event_msg/${str(p.type)}` : type || str(r.record_type) || "unknown")
      continue
    }
    const kind = str(p.type)
    if (kind === "message") {
      const role = str(p.role)
      if (role === "assistant") book.text(assistant(), textOf(p.content), time)
      else if (role === "user") userItem(p)
      else skip(stats, `message/${role || "?"}`)
    } else if (kind === "reasoning") {
      const text = [...parts(p.summary), ...parts(p.content)].join("\n\n")
      if (text.trim()) book.reasoning(assistant(), text, time)
    } else if (kind === "function_call" || kind === "custom_tool_call" || kind === "local_shell_call") {
      const raw = kind === "local_shell_call" ? "local_shell" : str(p.name)
      const input =
        kind === "custom_tool_call"
          ? str(p.input)
          : kind === "local_shell_call"
            ? { command: isRecord(p.action) ? p.action.command : undefined }
            : args(p.arguments)
      const mapped = codexTool(raw, input)
      book.tool(assistant(), {
        id: str(p.call_id) || str(p.id),
        name: mapped.name,
        input: mapped.input,
        ...(mapped.metadata ? { metadata: mapped.metadata } : {}),
        ...(mapped.name !== raw ? { original: raw } : {}),
        time,
      })
    } else if (kind === "function_call_output" || kind === "custom_tool_call_output") {
      const { content, error } = outputOf(p.output)
      book.result(str(p.call_id), { content, error, time })
      answered = true
    } else if (kind === "web_search_call") {
      const action = isRecord(p.action) ? p.action : {}
      const id = str(p.id) || `ws_${stats.records}`
      const query = str(action.query)
      book.tool(assistant(), { id, name: "websearch", input: { query }, original: "web_search", time })
      book.result(id, {
        content: [{ type: "text", text: query ? `Searched the web: ${query}` : "Searched the web" }],
        time,
      })
    } else skip(stats, `response_item/${kind || "?"}`)
  }

  function userItem(p: Record<string, unknown>) {
    const text = textOf(p.content)
    const files = (Array.isArray(p.content) ? p.content.filter(isRecord) : []).flatMap((c): InlineFile[] => {
      const image = c.type === "input_image" ? dataUrl(str(c.image_url)) : undefined
      return image ? [image] : []
    })
    const meta = isRecord(p.internal_chat_message_metadata_passthrough)
      ? p.internal_chat_message_metadata_passthrough
      : {}
    const kinds = Array.isArray(meta.content_item_kinds) ? meta.content_item_kinds.map(String) : undefined
    const typed = kinds ? kinds.some((k) => k.startsWith("user.")) : !CONTEXT.test(text)
    if (!typed && !files.length) return skip(stats, "message/user-context")
    step = undefined
    if (/^\s*<(user_shell_command|turn_aborted)>/.test(text))
      return book.synthetic(text, firstLine(text.replace(/<[^>]+>/g, " ")) ?? "Codex", time)
    book.user(text, files, time)
  }

  return book.build({ sessionID: sessionID ?? sessionOf(file), title: options.title, cwd, created, options })
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .filter(isRecord)
    .filter((c) => c.type === "input_text" || c.type === "output_text" || c.type === "text")
    .map((c) => str(c.text))
    .join("\n\n")
}

/** Тексты рассуждения: `summary_text` и `reasoning_text`; зашифрованное не читается. */
const parts = (value: unknown) =>
  (Array.isArray(value) ? value.filter(isRecord) : []).map((s) => str(s.text)).filter((t) => t.trim())

function args(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value
  const parsed = typeof value === "string" ? parse(value) : undefined
  return parsed ?? { arguments: str(value) }
}

/**
 * Результат вызова: строка (в ранних версиях — JSON `{output, metadata}`), объект
 * `{content, success}` или список частей (`input_text`, `input_image`).
 */
function outputOf(output: unknown): { content: Content[]; error: boolean } {
  if (typeof output === "string") {
    const wrapped = output.startsWith("{") ? parse(output) : undefined
    if (wrapped && typeof wrapped.output === "string")
      return { content: [{ type: "text", text: wrapped.output }], error: false }
    return { content: [{ type: "text", text: output }], error: false }
  }
  if (isRecord(output)) {
    const inner = outputOf(output.content ?? output.output ?? "")
    return { content: inner.content, error: output.success === false }
  }
  if (!Array.isArray(output)) return { content: [], error: false }
  const content = output.filter(isRecord).flatMap((c): Content[] => {
    if (typeof c.text === "string") return [{ type: "text", text: c.text }]
    const image = c.type === "input_image" ? dataUrl(str(c.image_url)) : undefined
    return image ? [{ type: "file", uri: str(c.image_url), mime: image.mime }] : []
  })
  // Части текста одного вывода («Script completed…», сам вывод) — одним текстом.
  return content.every((c) => c.type === "text")
    ? {
        content: [{ type: "text", text: content.map((c) => (c.type === "text" ? c.text : "")).join("") }],
        error: false,
      }
    : { content, error: false }
}

/** Взгляд на чат по началу и концу файла; название — из `session_index.jsonl`, если передано. */
export async function peek(file: string, names?: ReadonlyMap<string, string>): Promise<Peek> {
  const { head, tail, size } = await edges(file, 1024 * 1024, 64 * 1024)
  let sessionID: string | undefined
  let cwd: string | undefined
  let created: number | undefined
  let prompt: string | undefined
  for (const text of head) {
    const r = parse(text)
    if (!r) continue
    const p = isRecord(r.payload) ? r.payload : r
    if (r.type === "session_meta" || (!r.type && str(r.id))) {
      sessionID ??= str(p.id) || undefined
      cwd ??= str(p.cwd) || undefined
      created ??= epoch(p.timestamp) ?? epoch(r.timestamp)
    }
    if (prompt === undefined && p.type === "message" && p.role === "user") {
      const words = textOf(p.content)
      const meta = isRecord(p.internal_chat_message_metadata_passthrough)
        ? p.internal_chat_message_metadata_passthrough
        : {}
      const kinds = Array.isArray(meta.content_item_kinds) ? meta.content_item_kinds.map(String) : undefined
      if (kinds ? kinds.some((k) => k.startsWith("user.")) : !CONTEXT.test(words)) prompt = firstLine(words)
    }
  }
  let updated: number | undefined
  for (const text of tail) updated = epoch(parse(text)?.timestamp) ?? updated
  const id = sessionID ?? sessionOf(file)
  const title = names?.get(id) ?? prompt
  return {
    source: "codex",
    key: dedupKey("codex", id),
    sessionID: id,
    ...(title ? { title } : {}),
    ...(prompt ? { prompt } : {}),
    ...(cwd ? { cwd } : {}),
    ...(created ? { created } : {}),
    ...((updated ?? created) ? { updated: updated ?? created } : {}),
    size,
  }
}

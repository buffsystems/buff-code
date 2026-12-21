// Buff (#1138): черновик чата. Разборщик журнала (`claude-code.ts`, `codex.ts`) складывает в него
// ходы: слова человека, служебные вставки, ответы модели с рассуждением и инструментами, результаты
// инструментов, сжатия. Черновик собирает из них чат движка — ровно то, что берёт
// `SessionTransfer.import`: инструмент — завершённым шагом с входом и результатом, исходные даты,
// модель источника у ответа (провайдер — сам источник, так что чужие подписи рассуждений не уходят
// модели, которая продолжит чат).
import { create } from "@opencode/schema/identifier"
import { SessionTransfer } from "@opencode/schema/session-transfer"
import type { Content } from "@opencode/schema/tool"
import { Schema } from "effect"
import {
  MARK,
  dedupKey,
  firstLine,
  type Converted,
  type InlineFile,
  type Mark,
  type Options,
  type Source,
  type Stats,
  type ToolCall,
  type ToolResult,
} from "./model.js"

/** Провайдер у ответов источника: не настоящий, так что продолжающая модель не примет их за свои. */
const PROVIDER: Record<Source, string> = { claude: "claude-code", codex: "codex" }
type Part =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string; time: number }
  | { type: "tool"; call: ToolCall }

interface AssistantDraft {
  type: "assistant"
  model: string
  parts: Part[]
  created: number
  completed: number
}

type Draft =
  | { type: "user"; text: string; files: InlineFile[]; time: number }
  | { type: "synthetic"; text: string; description: string; time: number }
  | { type: "compaction"; summary: string; reason: "auto" | "manual"; time: number }
  | AssistantDraft

const EMPTY_OUTPUT = "(no output)"
const decode = Schema.decodeUnknownSync(SessionTransfer.Data)

/** Черновик чата: ходы по порядку, результаты инструментов — по id вызова. */
export function draft(source: Source, stats: Stats) {
  const drafts: Draft[] = []
  const calls = new Set<string>()
  const results = new Map<string, ToolResult>()
  let open: AssistantDraft | undefined
  let resume: Record<string, unknown> | undefined
  /** Первые слова человека — название, когда другого нет. */
  const firstPrompt = () => drafts.find((d): d is Extract<Draft, { type: "user" }> => d.type === "user")?.text

  const assistant = (model: string, time: number): AssistantDraft => {
    const made: AssistantDraft = { type: "assistant", model, parts: [], created: time, completed: time }
    drafts.push(made)
    open = made
    return made
  }
  const touch = (a: AssistantDraft, time: number) => {
    a.completed = Math.max(a.completed, time)
  }

  return {
    /** Новый ответ модели; дальнейшие части идут в него, пока не начат следующий. */
    assistant,
    /** Текущий ответ модели или новый. */
    current: (model: string, time: number) => open ?? assistant(model, time),
    close: () => {
      open = undefined
    },
    text(a: AssistantDraft, text: string, time: number) {
      if (!text.trim()) return
      a.parts.push({ type: "text", text })
      touch(a, time)
    },
    reasoning(a: AssistantDraft, text: string, time: number) {
      if (!text.trim()) return
      a.parts.push({ type: "reasoning", text, time })
      touch(a, time)
    },
    tool(a: AssistantDraft, call: ToolCall) {
      if (calls.has(call.id)) return
      calls.add(call.id)
      a.parts.push({ type: "tool", call })
      touch(a, call.time)
    },
    /**
     * Buff (#1174): где источник сам может продолжить этот разговор — ложится на последний ответ
     * модели так же, как у чата, который ведёт Claude Code из Buff Code.
     */
    resume(state: Record<string, unknown>) {
      resume = state
    },
    /** Результат инструмента; вызова нет — отброшен (его ответ ушёл с другой ветки). */
    result(id: string, result: ToolResult) {
      if (!calls.has(id)) {
        stats.orphans++
        return
      }
      stats.images += result.content.filter((c) => c.type === "file").length
      results.set(id, result)
    },
    hasCall: (id: string) => calls.has(id),
    user(text: string, files: InlineFile[], time: number) {
      if (!text.trim() && !files.length) return
      open = undefined
      stats.images += files.length
      drafts.push({ type: "user", text, files, time })
    },
    synthetic(text: string, description: string, time: number) {
      if (!text.trim()) return
      open = undefined
      drafts.push({ type: "synthetic", text, description, time })
    },
    compaction(summary: string, reason: "auto" | "manual", time: number) {
      if (!summary.trim()) return
      open = undefined
      drafts.push({ type: "compaction", summary, reason, time })
    },
    firstPrompt,
    build(input: { sessionID: string; title?: string; cwd?: string; created?: number; options: Options }): Converted {
      const { options } = input
      const times = drafts.map((d) => (d.type === "assistant" ? d.created : d.time))
      const created = input.created ?? (times.length ? Math.min(...times) : Date.now())
      let clock = created
      const at = (time: number) => {
        clock = Math.max(clock, time)
        return clock++
      }
      const message = (d: Draft): unknown[] => {
        if (d.type === "user") {
          const files = d.files.map((f) => ({
            data: f.data,
            mime: f.mime,
            source: { type: "inline" },
            ...(f.name ? { name: f.name } : {}),
          }))
          const time = at(d.time)
          return [
            {
              id: messageID(time),
              type: "user",
              text: d.text,
              ...(files.length ? { files } : {}),
              time: { created: time },
            },
          ]
        }
        if (d.type === "synthetic") {
          const time = at(d.time)
          return [
            {
              id: messageID(time),
              type: "synthetic",
              text: d.text,
              description: d.description,
              time: { created: time },
            },
          ]
        }
        if (d.type === "compaction") {
          const time = at(d.time)
          return [
            {
              id: messageID(time),
              type: "compaction",
              status: "completed",
              reason: d.reason,
              summary: d.summary,
              recent: "",
              time: { created: time },
            },
          ]
        }
        if (!d.parts.length) return []
        const start = at(d.created)
        const content = d.parts.map((p) => {
          if (p.type === "text") return { type: "text", text: p.text }
          if (p.type === "reasoning")
            return { type: "reasoning", text: p.text, time: { created: p.time, completed: p.time } }
          stats.tools++
          return toolPart(p.call, results.get(p.call.id), stats, options.live === true && d === drafts.at(-1))
        })
        const end = at(
          Math.max(d.completed, ...d.parts.map((p) => (p.type === "tool" ? (results.get(p.call.id)?.time ?? 0) : 0))),
        )
        return [
          {
            id: messageID(start),
            type: "assistant",
            agent: "build",
            model: { providerID: PROVIDER[source], id: d.model || PROVIDER[source] },
            content,
            finish: content.some((c) => c.type === "tool") ? "tool-calls" : "stop",
            time: { created: start, completed: end },
          },
        ]
      }
      // Ход Buff Code закрыт отметкой простоя: по ней окно и консоль делят ходы, считают их время и
      // правки. Без отметок новый ход после импорта тянулся бы к первым словам всего чата.
      let turn = false
      const idle = () => {
        if (!turn) return []
        turn = false
        const time = at(clock)
        return [{ id: messageID(time), type: "idle", outcome: "succeeded", time: { created: time } }]
      }
      const body = drafts.flatMap((d): unknown[] => {
        const closed = d.type === "user" ? idle() : []
        const made = message(d)
        turn ||= made.length > 0
        return [...closed, ...made]
      })
      const answered = body.findLastIndex((m) => (m as { type: string }).type === "assistant")
      const messages = [
        ...body.map((m, index) => (resume && index === answered ? { ...(m as object), providerState: resume } : m)),
        // Buff (#1198): источник ещё работает — ход идёт, закрывать его рано.
        ...(options.live ? [] : idle()),
      ]
      stats.messages = messages.filter((m) => (m as { type: string }).type !== "idle").length
      const updated = Math.max(created, clock - 1)
      const key = dedupKey(source, input.sessionID)
      const title = input.title?.trim() || options.title?.trim() || firstLine(firstPrompt()) || undefined
      const mark: Mark = { source, key, ...(options.importID ? { import: options.importID } : {}) }
      const data = decode({
        info: {
          id: "ses_" + create(true, created),
          projectID: "global",
          title: title ?? options.untitled,
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created, updated, idle: updated, viewed: updated },
          outcome: "succeeded",
          location: { directory: options.directory ?? input.cwd ?? options.home },
          metadata: { [MARK]: mark },
        },
        messages,
      })
      return { source, key, sessionID: input.sessionID, title, cwd: input.cwd, created, updated, data, stats }
    },
  }
}

export type Draftbook = ReturnType<typeof draft>
export type Assistant = AssistantDraft

const messageID = (time: number) => "msg_" + create(false, time)

function toolPart(call: ToolCall, result: ToolResult | undefined, stats: Stats, going = false) {
  const metadata = {
    ...call.metadata,
    ...(call.original ? { importedTool: call.original } : {}),
  }
  const meta = Object.keys(metadata).length ? { metadata } : {}
  const time = { created: call.time, completed: result?.time ?? call.time }
  // Buff (#1198): источник ещё выполняет вызов.
  if (!result && going)
    return {
      type: "tool",
      id: call.id,
      name: call.name,
      state: { status: "running", input: call.input, metadata },
      time: { created: call.time },
    }
  if (!result) {
    stats.unanswered++
    return {
      type: "tool",
      id: call.id,
      name: call.name,
      state: {
        status: "error",
        input: call.input,
        error: { type: "tool.result-missing", message: "The tool did not return a result" },
        ...meta,
      },
      time,
    }
  }
  const content = result.content.length ? result.content : [{ type: "text" as const, text: EMPTY_OUTPUT }]
  const filled = content.map((c) => (c.type === "text" && !c.text ? { ...c, text: EMPTY_OUTPUT } : c))
  if (result.error)
    return {
      type: "tool",
      id: call.id,
      name: call.name,
      state: {
        status: "error",
        input: call.input,
        error: { type: "tool.execution", message: errorLine(filled) },
        content: filled,
        ...meta,
      },
      time,
    }
  return {
    type: "tool",
    id: call.id,
    name: call.name,
    state: { status: "completed", input: call.input, content: filled, ...meta },
    time,
  }
}

const errorLine = (content: Content[]) => {
  const text = content.find((c) => c.type === "text")
  return (text?.type === "text" ? text.text : "").slice(0, 500) || "The tool failed"
}

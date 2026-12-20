// Buff (#1174): ход Claude Code — событиями модели, которые Buff Code уже умеет писать в чат.
//
// `stream_event` несёт события Messages API как есть. Один ответ модели (`message_start` …
// `message_stop`) — один шаг Buff Code: текст и рассуждение идут по мере набора, вызов инструмента
// объявляется, когда его вход набран целиком. Инструменты исполняет сам Claude Code, поэтому имена и
// вход переводятся в инструменты Buff Code (`Bash` → `shell`): лента рисует их своими карточками.
export * as ClaudeTranslate from "./translate.js"

import { LLMEvent, Usage, type FinishReason } from "@opencode/ai"
import type { Content } from "@opencode/schema/tool"
import { resultContent } from "../harness-import/chats/claude-code.js"
import { claudeTool } from "../harness-import/chats/tools.js"
import { isRecord, str } from "../harness-import/chats/model.js"
import { ClaudePermission } from "./permission.js"
import type { ClaudeProtocol } from "./protocol.js"

/** Сервер наших инструментов в Claude Code: его инструменты зовутся `mcp__buff__<имя>`. */
export const BRIDGE = "buff"
const BRIDGE_PREFIX = `mcp__${BRIDGE}__`

/**
 * Служебные вызовы самого Claude Code: поиск собственных отложенных инструментов. Человеку это не
 * шаг работы — в ленту они не попадают.
 */
const INTERNAL = new Set(["ToolSearch"])
export const internal = (name: string) => INTERNAL.has(name)

export interface ToolName {
  /** Имя инструмента в ленте Buff Code. */
  readonly name: string
  readonly input: Record<string, unknown>
  /** Инструмент Buff Code, отданный Claude Code: исполняем мы, а не он. */
  readonly bridged: boolean
}

export function tool(name: string, input: Record<string, unknown>): ToolName {
  if (name.startsWith(BRIDGE_PREFIX)) return { name: name.slice(BRIDGE_PREFIX.length), input, bridged: true }
  if (name === "AskUserQuestion") return { name: "question", input: ClaudePermission.questions(input), bridged: false }
  const mapped = claudeTool(name, input)
  return { name: mapped.name, input: mapped.input, bridged: false }
}

const FINISH: Record<string, FinishReason> = {
  end_turn: "stop",
  stop_sequence: "stop",
  pause_turn: "stop",
  tool_use: "tool-calls",
  max_tokens: "length",
  model_context_window_exceeded: "length",
  refusal: "content-filter",
}

export function usage(value: ClaudeProtocol.Usage | undefined): Usage | undefined {
  if (!value) return undefined
  const nonCached = value.input_tokens ?? 0
  const cacheRead = value.cache_read_input_tokens ?? 0
  const cacheWrite = value.cache_creation_input_tokens ?? 0
  const input = nonCached + cacheRead + cacheWrite
  const output = value.output_tokens ?? 0
  return new Usage({
    inputTokens: input,
    outputTokens: output,
    contextTokens: input + output,
    nonCachedInputTokens: nonCached,
    cacheReadInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
    reasoningTokens: value.output_tokens_details?.thinking_tokens ?? 0,
    totalTokens: input + output,
  })
}

export interface Finished {
  readonly reason: FinishReason
  readonly raw: string | undefined
  readonly usage: Usage | undefined
  /** Вызовы этого ответа: их результаты придут от Claude Code отдельными сообщениями. */
  readonly tools: ReadonlyArray<{ readonly id: string; readonly name: string; readonly bridged: boolean }>
}

interface Block {
  readonly type: "text" | "reasoning" | "tool" | "other"
  readonly id: string
  readonly name: string
  json: string
  started: boolean
}

/**
 * Собирает события одного ответа модели. `push` отдаёт события Buff Code на каждое событие потока;
 * после `message_stop` ответ закончен — `finished()` говорит чем.
 */
export function message() {
  const blocks = new Map<number, Block>()
  const tools: Array<{ id: string; name: string; bridged: boolean }> = []
  let id = "message"
  let stop: string | undefined
  let used: ClaudeProtocol.Usage | undefined
  let done: Finished | undefined

  const push = (event: Record<string, unknown>): LLMEvent[] => {
    const index = typeof event.index === "number" ? event.index : 0
    switch (event.type) {
      case "message_start": {
        const started = isRecord(event.message) ? event.message : {}
        id = str(started.id) || id
        used = isRecord(started.usage) ? (started.usage as ClaudeProtocol.Usage) : used
        return []
      }
      case "content_block_start": {
        const block = isRecord(event.content_block) ? event.content_block : {}
        if (block.type === "text") {
          blocks.set(index, { type: "text", id: `${id}:${index}`, name: "", json: "", started: false })
          return []
        }
        if (block.type === "thinking") {
          blocks.set(index, { type: "reasoning", id: `${id}:${index}`, name: "", json: "", started: false })
          return []
        }
        if (block.type === "tool_use") {
          const name = str(block.name)
          if (internal(name)) {
            blocks.set(index, { type: "other", id: `${id}:${index}`, name: "", json: "", started: false })
            return []
          }
          blocks.set(index, { type: "tool", id: str(block.id), name, json: "", started: true })
          return [LLMEvent.toolInputStart({ id: str(block.id), name: tool(name, {}).name })]
        }
        blocks.set(index, { type: "other", id: `${id}:${index}`, name: "", json: "", started: false })
        return []
      }
      case "content_block_delta": {
        const block = blocks.get(index)
        const delta = isRecord(event.delta) ? event.delta : {}
        if (!block) return []
        if (block.type === "tool" && delta.type === "input_json_delta") {
          block.json += str(delta.partial_json)
          return []
        }
        const text =
          delta.type === "text_delta" ? str(delta.text) : delta.type === "thinking_delta" ? str(delta.thinking) : ""
        // Пустой блок (рассуждение, которое Claude Code не показывает) в чат не попадает вовсе.
        if (!text || (block.type !== "text" && block.type !== "reasoning")) return []
        const opened = block.started
        block.started = true
        if (block.type === "text")
          return [...(opened ? [] : [LLMEvent.textStart({ id: block.id })]), LLMEvent.textDelta({ id: block.id, text })]
        return [
          ...(opened ? [] : [LLMEvent.reasoningStart({ id: block.id })]),
          LLMEvent.reasoningDelta({ id: block.id, text }),
        ]
      }
      case "content_block_stop": {
        const block = blocks.get(index)
        blocks.delete(index)
        if (!block?.started) return []
        if (block.type === "text") return [LLMEvent.textEnd({ id: block.id })]
        if (block.type === "reasoning") return [LLMEvent.reasoningEnd({ id: block.id })]
        if (block.type !== "tool") return []
        const mapped = tool(block.name, parseInput(block.json))
        tools.push({ id: block.id, name: mapped.name, bridged: mapped.bridged })
        return [
          LLMEvent.toolInputEnd({ id: block.id, name: mapped.name }),
          LLMEvent.toolCall({ id: block.id, name: mapped.name, input: mapped.input }),
        ]
      }
      case "message_delta": {
        const delta = isRecord(event.delta) ? event.delta : {}
        stop = str(delta.stop_reason) || stop
        used = isRecord(event.usage) ? { ...used, ...(event.usage as ClaudeProtocol.Usage) } : used
        return []
      }
      case "message_stop": {
        const reason = FINISH[stop ?? ""] ?? (tools.length > 0 ? "tool-calls" : "stop")
        done = { reason, raw: stop, usage: usage(used), tools }
        return [LLMEvent.stepFinish({ index: 0, reason: { normalized: reason, raw: stop }, usage: done.usage })]
      }
      default:
        return []
    }
  }

  return { push, finished: () => done }
}

function parseInput(json: string): Record<string, unknown> {
  if (!json.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(json)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export interface ToolResult {
  readonly id: string
  readonly content: Content[]
  readonly error: boolean
}

/** Результаты инструментов из сообщения `user`, которым Claude Code отвечает модели. */
export function results(content: string | ReadonlyArray<Record<string, unknown>>): ToolResult[] {
  if (typeof content === "string") return []
  return content
    .filter((block) => block.type === "tool_result" && str(block.tool_use_id))
    .map((block) => ({
      id: str(block.tool_use_id),
      content: resultContent(block.content),
      error: block.is_error === true,
    }))
}

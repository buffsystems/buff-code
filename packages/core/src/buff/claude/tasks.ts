// Buff (#1174): субагенты и фоновые команды Claude Code — фоновой работой Buff Code.
//
// Claude Code запускает субагента или команду в фон и продолжает ход; по завершении сам начинает
// новый ход. В Buff Code субагент — дочерний чат, который читает его сообщения по мере работы, а
// фоновая команда — строка «Фоновой работы»; оба видны теми же списками, что и своя фоновая работа,
// и останавливаются оттуда же. Движок (он глобальный) называет здесь события, а плагин, у которого
// есть чаты, заводит дочерний чат, пишет отметку о завершении и будит чат на ход Claude Code.
export * as ClaudeTasks from "./tasks.js"

import { LLMEvent } from "@opencode/ai"
import type { Effect } from "effect"
import { ClaudeTranslate } from "./translate.js"

export interface Info {
  /** Задача у Claude Code. */
  readonly id: string
  readonly kind: "agent" | "shell"
  /** Под чем её знает Buff Code: чат субагента или идентификатор фоновой команды. */
  readonly publicID: string
  readonly description: string
  /** Что поручено субагенту. */
  readonly prompt?: string
  readonly agent?: string
  readonly started: number
}

export type Event =
  | { readonly type: "started"; readonly parent: string; readonly task: Info }
  | {
      readonly type: "finished"
      readonly parent: string
      readonly task: Info
      /** `completed`, `stopped`, `failed` — как назвал Claude Code. */
      readonly status: string
      readonly summary: string
    }
  /** Claude Code начал ход сам, и его никто не читает. */
  | { readonly type: "turn"; readonly parent: string }

const listeners = new Set<(event: Event) => void>()

export function subscribe(listener: (event: Event) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emit(event: Event) {
  listeners.forEach((listener) => listener(event))
}

/** Идущие задачи — по тому, под чем их знает Buff Code: чей это чат и как задачу остановить. */
export const running = new Map<
  string,
  {
    readonly parent: string
    readonly stop: Effect.Effect<void>
    /** Что это за задача (#1226) — у запущенной в фон; субагента, которого ждёт сам ход, в счёте нет. */
    readonly background?: Info
  }
>()

/** Фоновая команда Claude Code в списках Buff Code. */
export const shellID = (task: string) => `cct_${task}`

const str = (value: unknown) => (typeof value === "string" ? value : "")

/**
 * Сообщение субагента приходит готовыми блоками, а не потоком: каждый блок — сразу целиком.
 * `key` различает блоки одного шага.
 */
export function events(content: ReadonlyArray<Record<string, unknown>>, key: string): LLMEvent[] {
  return content.flatMap((block, index): LLMEvent[] => {
    const id = `${key}:${index}`
    if (block.type === "text" && str(block.text))
      return [LLMEvent.textStart({ id }), LLMEvent.textDelta({ id, text: str(block.text) }), LLMEvent.textEnd({ id })]
    if (block.type === "thinking" && str(block.thinking))
      return [
        LLMEvent.reasoningStart({ id }),
        LLMEvent.reasoningDelta({ id, text: str(block.thinking) }),
        LLMEvent.reasoningEnd({ id }),
      ]
    if (block.type !== "tool_use" || ClaudeTranslate.internal(str(block.name))) return []
    const input =
      typeof block.input === "object" && block.input !== null ? (block.input as Record<string, unknown>) : {}
    const mapped = ClaudeTranslate.tool(str(block.name), input)
    return [
      LLMEvent.toolInputStart({ id: str(block.id), name: mapped.name }),
      LLMEvent.toolInputEnd({ id: str(block.id), name: mapped.name }),
      LLMEvent.toolCall({ id: str(block.id), name: mapped.name, input: mapped.input }),
    ]
  })
}

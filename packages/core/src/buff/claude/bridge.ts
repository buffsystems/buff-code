// Buff (#1174): инструменты Buff Code, отданные Claude Code.
//
// Claude Code подключает «сервер MCP», который живёт у запустившей его программы: сообщения MCP
// идут по тому же каналу, что и ход (`mcp_message`). Так отправка файла человеку и подключения
// Buff Code доступны модели без второго процесса и без порта; исполняет их Buff Code — со своими
// правилами разрешений и своей карточкой в ленте.
export * as ClaudeBridge from "./bridge.js"

import type { Content } from "@opencode/schema/tool"
import { Effect, type Schema } from "effect"
import type { ClaudeProtocol } from "./protocol.js"

export interface Outcome {
  readonly content: ReadonlyArray<Content>
  readonly error: boolean
  readonly metadata?: Record<string, Schema.Json>
}

export interface Definition {
  readonly name: string
  readonly description: string
  readonly inputSchema: unknown
}

export interface Tools {
  readonly list: Effect.Effect<ReadonlyArray<Definition>>
  /** `id` — вызов в ответе модели, которому принадлежит исполнение. */
  readonly call: (name: string, input: Record<string, unknown>, id: string | undefined) => Effect.Effect<Outcome>
}

const DATA_URL = /^data:([^;,]+);base64,(.*)$/s

/** Содержимое результата — содержимым MCP: текст текстом, картинка картинкой. */
export function content(items: ReadonlyArray<Content>) {
  return items.map((item) => {
    if (item.type === "text") return { type: "text", text: item.text }
    const data = DATA_URL.exec(item.uri)
    if (data && item.mime.startsWith("image/")) return { type: "image", data: data[2]!, mimeType: data[1]! }
    return { type: "text", text: `[file: ${item.name ?? item.uri.slice(0, 200)}]` }
  })
}

/** Ответ на сообщение MCP; у уведомления (без `id`) ответа по сути нет, но канал ждёт подтверждения. */
export const answer = Effect.fn("ClaudeBridge.answer")(function* (
  message: ClaudeProtocol.McpMessage["message"],
  tools: Tools,
) {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id ?? 0, result })
  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion:
          typeof message.params?.protocolVersion === "string" ? message.params.protocolVersion : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "buff", version: "1" },
      })
    case "tools/list":
      return reply({ tools: yield* tools.list })
    case "tools/call": {
      const params = message.params ?? {}
      const meta = isRecord(params._meta) ? params._meta : {}
      const id = meta["claudecode/toolUseId"]
      const outcome = yield* tools.call(
        typeof params.name === "string" ? params.name : "",
        isRecord(params.arguments) ? params.arguments : {},
        typeof id === "string" ? id : undefined,
      )
      return reply({ content: content(outcome.content), isError: outcome.error })
    }
    default:
      if (message.id === undefined) return reply({})
      return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } }
  }
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

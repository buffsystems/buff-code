export * as ClaudeOneshot from "./oneshot.js"

import { start, stopTree } from "@opencode/util/launch"
import os from "node:os"
import { Option, Schema } from "effect"
import { createInterface } from "node:readline"
import type { BuffProviderFetch } from "../provider-fetch.js"
import { ClaudeCli } from "./cli.js"
import { ClaudeErrors } from "./errors.js"
import { ClaudeProtocol } from "./protocol.js"

/**
 * Разовый запрос к модели Claude Code (#1174): название чата, текст коммита. Слой моделей шлёт
 * запрос в формате Anthropic; по сети он не уходит — на него отвечает разовый `claude -p` без
 * инструментов и без записи сессии, а его поток событий отдаётся обратно как есть.
 */

const Body = Schema.Struct({
  model: Schema.optional(Schema.String),
  stream: Schema.optional(Schema.Boolean),
  system: Schema.optional(Schema.Unknown),
  messages: Schema.optional(Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown }))),
})
type Body = typeof Body.Type
const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Body))

const text = (content: unknown): string => {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .flatMap((block: { type?: string; text?: string }) => (block?.type === "text" && block.text ? [block.text] : []))
    .join("\n")
}

/** Разговор одним сообщением: единственная реплика человека — как есть, иначе — с подписями ролей. */
export function prompt(messages: Body["messages"]): string {
  const said = (messages ?? []).map((message) => ({ role: message.role, text: text(message.content) }))
  if (said.length === 1) return said[0]!.text
  return said.map((message) => `${message.role === "assistant" ? "Assistant" : "User"}: ${message.text}`).join("\n\n")
}

export function args(body: Body): string[] {
  const system = typeof body.system === "string" ? body.system : text(body.system)
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--no-session-persistence",
    "--disable-slash-commands",
    "--strict-mcp-config",
    "--tools",
    "",
    ...(body.model ? ["--model", body.model] : []),
    ...(system ? ["--system-prompt", system] : []),
  ]
}

const STATUS: Record<ReturnType<typeof ClaudeErrors.kind>, number> = {
  auth: 401,
  limit: 429,
  billing: 402,
  overloaded: 529,
  stopped: 499,
  other: 500,
}

/** Сколько разовый запрос может молчать, прежде чем его процесс будет снят. */
const SILENCE_MS = 120_000

const refusal = (failure: ClaudeErrors.Failure) =>
  new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: failure.text } }), {
    status: STATUS[ClaudeErrors.kind(failure)],
    headers: { "content-type": "application/json", "x-should-retry": "false" },
  })

const sse = (event: Record<string, unknown>) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`

export const fetch: BuffProviderFetch.Fetch = async (request, signal) => {
  const body = Option.getOrElse(decodeBody(await request.text()), (): Body => ({}))
  const bin = ClaudeCli.binary()
  if (!bin) return refusal({ text: "Claude Code is not installed" })
  const child = start(bin, args(body), { cwd: os.tmpdir(), env: ClaudeCli.environment() })
  signal.addEventListener("abort", () => stopTree(child), { once: true })
  child.stdin.on("error", () => undefined)
  child.stdin.end(prompt(body.messages))
  const stderr: string[] = []
  createInterface({ input: child.stderr }).on("line", (line) => stderr.push(line))

  const encoder = new TextEncoder()
  const events: Record<string, unknown>[] = []
  return new Promise<Response>((resolve) => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    let answered = false
    const answer = (response: Response) => {
      if (answered) return
      answered = true
      resolve(response)
    }
    // Поток открывается с первым событием модели: отказ до него — ответ с кодом, а не обрыв потока.
    const stream = new ReadableStream<Uint8Array>({
      start: (value) => {
        controller = value
      },
      cancel: () => {
        stopTree(child)
      },
    })
    const fail = (failure: ClaudeErrors.Failure) => {
      if (!answered) return answer(refusal(failure))
      controller?.enqueue(encoder.encode(sse({ type: "error", error: { type: "api_error", message: failure.text } })))
      controller?.close()
      controller = undefined
    }
    // Разовый запрос (заголовок чата, сводка) не должен висеть: молчит дольше срока — процесс снимаем.
    const silent = () => {
      stopTree(child)
      fail({ text: "Claude Code did not answer in time" })
    }
    let watchdog = setTimeout(silent, SILENCE_MS)
    createInterface({ input: child.stdout }).on("line", (line) => {
      clearTimeout(watchdog)
      watchdog = setTimeout(silent, SILENCE_MS)
      const item = ClaudeProtocol.decode(line)
      if (item?.type === "stream_event" && !item.parent_tool_use_id) {
        if (!body.stream) return void events.push(item.event)
        if (!answered) answer(new Response(stream, { headers: { "content-type": "text/event-stream" } }))
        controller?.enqueue(encoder.encode(sse(item.event)))
        return
      }
      if (item?.type !== "result") return
      if (item.is_error)
        return fail({
          text: item.result ?? item.errors?.join("\n") ?? "",
          status: item.api_error_status ?? undefined,
          subtype: item.subtype,
        })
      if (body.stream) {
        controller?.close()
        controller = undefined
        return
      }
      answer(
        new Response(
          JSON.stringify({
            id: "msg_claude_code",
            type: "message",
            role: "assistant",
            model: body.model,
            content: [{ type: "text", text: item.result ?? "" }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: item.usage ?? { input_tokens: 0, output_tokens: 0 },
          }),
          { headers: { "content-type": "application/json" } },
        ),
      )
    })
    child.on("error", () => fail({ text: "Claude Code did not start" }))
    child.on("close", (code) => {
      clearTimeout(watchdog)
      if (controller || !answered) fail({ text: stderr.join("\n") || `Claude Code exited with code ${code}` })
    })
  })
}

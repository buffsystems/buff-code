export * as OfficeServer from "./server.js"

import { Server } from "@modelcontextprotocol/server"
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio"

/**
 * Каркас MCP-сервера одного приложения Office. Описание каждого инструмента — текст для модели —
 * лежит в файле `tools.md` приложения (раздел `## <имя>`), в коде только схема входа и работа.
 */

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export type Schema = {
  type: "object"
  properties: { [key: string]: Json }
  required: string[]
  additionalProperties: false
}

export type Image = { readonly data: Uint8Array; readonly mime: string }
export type Result = { readonly text: string; readonly images?: readonly Image[] }

export interface Tool {
  readonly name: string
  readonly input: Schema
  readonly run: (input: Record<string, unknown>) => Promise<Result>
}

export interface App {
  readonly name: string
  /** Тексты описаний — содержимое `tools.md`. */
  readonly descriptions: string
  readonly tools: readonly Tool[]
}

/** Разделы `## имя` файла описаний: имя → текст. */
export function sections(markdown: string): Map<string, string> {
  const found = new Map<string, string>()
  const parts = markdown.split(/^## +/m).slice(1)
  for (const part of parts) {
    const newline = part.indexOf("\n")
    const name = (newline < 0 ? part : part.slice(0, newline)).trim()
    found.set(name, newline < 0 ? "" : part.slice(newline + 1).trim())
  }
  return found
}

/** Инструменты в виде ответа `tools/list`; инструмент без описания — ошибка сборки, не тишина. */
export function listing(app: App) {
  const texts = sections(app.descriptions)
  return app.tools.map((tool) => {
    const description = texts.get(tool.name)
    if (!description) throw new Error(`${app.name}: no description for tool ${tool.name}`)
    return { name: tool.name, description, inputSchema: tool.input }
  })
}

/** Выполнить вызов: ошибка инструмента — ответ с `isError`, а не обрыв сервера. */
export async function call(app: App, name: string, input: Record<string, unknown>) {
  const tool = app.tools.find((item) => item.name === name)
  if (!tool) return { content: [{ type: "text" as const, text: `Unknown tool: ${name}` }], isError: true }
  try {
    const result = await tool.run(input)
    return {
      content: [
        { type: "text" as const, text: result.text },
        ...(result.images ?? []).map((image) => ({
          type: "image" as const,
          data: Buffer.from(image.data).toString("base64"),
          mimeType: image.mime,
        })),
      ],
      isError: false,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { content: [{ type: "text" as const, text: message }], isError: true }
  }
}

/** Обслуживать приложение на stdio, пока клиент не закроет соединение. */
export async function serve(app: App): Promise<void> {
  // stdout — канал протокола: всё, что библиотеки печатают сами, уходит в stderr.
  const log = (...values: unknown[]) => process.stderr.write(`${values.map(String).join(" ")}\n`)
  Object.assign(globalThis.console, { log, info: log, debug: log })
  const tools = listing(app)
  const server = new Server({ name: app.name, version: "1.0.0" }, { capabilities: { tools: {} } })
  server.setRequestHandler("tools/list", () => Promise.resolve({ tools }))
  server.setRequestHandler("tools/call", ({ params }) => call(app, params.name, params.arguments ?? {}))
  const closed = new Promise<void>((resolve) => {
    server.onclose = () => resolve()
  })
  await server.connect(new StdioServerTransport())
  // Клиент закрыл вход — сервер больше не нужен; сам транспорт конец входа не замечает.
  process.stdin.once("end", () => void server.close())
  await closed
}

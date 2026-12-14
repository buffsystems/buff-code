// Эталон чата для сравнения: сообщения без случайных id, время — ISO, байты вложений — длиной.
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { SessionTransfer } from "@opencode/schema/session-transfer"
import { Schema } from "effect"
import type { HarnessChatsModel } from "../../../../src/buff/harness-import/chats/index"

const encode = Schema.encodeSync(SessionTransfer.Data)

export const fixture = (name: string) => path.join(import.meta.dir, "fixtures", name)

const iso = (ms: unknown) => (typeof ms === "number" ? new Date(ms).toISOString() : ms)

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => !(k === "id" && typeof v === "string" && /^(msg|ses)_/.test(v)))
      .map(([k, v]) => {
        if (k === "data" && typeof v === "string") return [k, `<${v.length} base64>`]
        if (k === "uri" && typeof v === "string" && v.startsWith("data:"))
          return [k, `${v.slice(0, v.indexOf(","))},<${v.length}>`]
        if (k === "created" || k === "completed" || k === "updated" || k === "idle" || k === "viewed")
          return [k, iso(v)]
        return [k, strip(v)]
      }),
  )
}

export function view(chat: HarnessChatsModel.Converted) {
  const data = encode(chat.data)
  return {
    key: chat.key,
    title: chat.title,
    cwd: chat.cwd,
    info: strip({
      title: data.info.title,
      time: data.info.time,
      location: data.info.location,
      metadata: data.info.metadata,
    }),
    messages: strip(data.messages),
    stats: chat.stats,
  }
}

/** Сравнить с эталоном `<name>.golden.json`; `UPDATE_GOLDEN=1` — переписать эталон. */
export function golden(name: string, actual: unknown) {
  const file = fixture(`${name}.golden.json`)
  const text = JSON.stringify(actual, null, 2) + "\n"
  if (process.env.UPDATE_GOLDEN === "1") writeFileSync(file, text)
  return JSON.parse(readFileSync(file, "utf8")) as unknown
}

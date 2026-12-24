// Buff (autonomous-dev/cloud-front#1253): какие сессии Claude Code вёл сам Buff Code. Каждая оставляет
// у Claude Code такой же файл, как начатая человеком, и по файлу их не отличить — а чат для неё здесь
// уже есть. Знают об этом двое: ответы чата (отметка продолжения, где хозяин — сам чат) и запись
// движка о сессии, сделанная при её начале, — она есть и тогда, когда ответа не дошло ни одного.
export * as ClaudeOwn from "./own.js"

import { and, asc, eq, sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../../database/database.js"
import type { KV } from "../../kv.js"
import { SessionMessageTable, SessionTable } from "../../session/sql.js"

const PREFIX = "buff.claudeOwn."

/** Чат `chat` начал сессию Claude Code `session`. */
export const remember = (kv: KV.Interface, session: string, chat: string) => kv.set(PREFIX + session, chat)

/** Сессию Claude Code `session` начал Buff Code — по записи движка. */
export const remembered = (kv: KV.Interface, session: string) =>
  kv.get(PREFIX + session).pipe(Effect.map((chat) => chat !== undefined))

/**
 * Сессии Claude Code → чаты, которые их ведут, по ответам самих чатов. У ветки в ответах остаётся
 * отметка исходного чата: сессия — его, а не её. База читается чат за чатом: одним запросом по всей
 * истории она надолго заняла бы процесс.
 */
export const led = Effect.fn("ClaudeOwn.led")(function* (db: Database.Interface["db"]) {
  const session = sql<string | null>`json_extract(${SessionMessageTable.data}, '$.providerState.session')`
  const owner = sql`json_extract(${SessionMessageTable.data}, '$.providerState.owner')`
  const found = new Map<string, string>()
  const chats = yield* db.select({ id: SessionTable.id }).from(SessionTable).orderBy(asc(SessionTable.id)).all().pipe(Effect.orDie)
  for (const chat of chats) {
    const rows = yield* db
      .selectDistinct({ session })
      .from(SessionMessageTable)
      .where(
        and(eq(SessionMessageTable.session_id, chat.id), eq(SessionMessageTable.type, "assistant"), eq(owner, chat.id)),
      )
      .all()
      .pipe(Effect.orDie)
    for (const row of rows) if (row.session) found.set(row.session, chat.id)
    yield* Effect.yieldNow
  }
  return found
})

/** Все сессии Claude Code, которые вёл Buff Code, — и те, чей чат уже удалён. */
export const all = Effect.fn("ClaudeOwn.all")(function* (db: Database.Interface["db"], kv: KV.Interface) {
  const found = new Set((yield* led(db)).keys())
  let after: string | undefined
  do {
    const page = yield* kv.scan({ prefix: PREFIX, limit: 1000, ...(after ? { after } : {}) })
    for (const entry of page.entries) found.add(entry.key.slice(PREFIX.length))
    after = page.next
  } while (after)
  return found
})

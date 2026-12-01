export * as BuffSearchPlugin from "./search.js"

import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Scope } from "effect"
import { define, type Context } from "@opencode/plugin/effect/plugin"
import { BuffSearch } from "@opencode/schema/buff-search"
import { Database } from "../database/database.js"
import { SessionMessageTable, SessionTable } from "../session/sql.js"
import { BuffLocale } from "./locale.js"

/**
 * Поиск по тексту переписки (#453). Сообщения лежат в базе целиком; база отбирает те, где
 * искомое встречается хоть где-то (в привычных написаниях), а точное совпадение без учёта
 * регистра и фрагмент считаются уже по тексту сообщения — так служебные поля не дают ложных
 * находок. Ищем в основных сессиях: переписка субагента — часть работы, а не разговор.
 */

/**
 * Условие «в сообщении встречается этот текст». Сообщение хранится как JSON, поэтому кавычки и
 * переводы строк в нём записаны с обратной чертой — так же записываем и искомое. Знаки, которые
 * у LIKE значат «что угодно», ищутся как сами знаки.
 */
const contains = (text: string) => {
  const stored = JSON.stringify(text).slice(1, -1)
  const pattern = `%${stored.replace(/[!%_]/g, (sign) => `!${sign}`)}%`
  return sql`${SessionMessageTable.data} LIKE ${pattern} ESCAPE '!'`
}

/** Сообщения основных чатов, где искомое встречается хоть где-то. */
const matching = (query: string) =>
  and(
    isNull(SessionTable.parent_id),
    inArray(SessionMessageTable.type, ["user", "assistant"]),
    or(...BuffSearch.variants(query).map(contains)),
  )

/** Сколько раз подряд добираем страницу, если база дала чаты без настоящего совпадения в тексте. */
const ROUNDS = 5

/**
 * Страница поиска (#1032). Ничего не читается целиком: база сама отбирает чаты (по свежему
 * совпадению, не больше просимого) и считает совпадения в каждом; из чата читаются только
 * его последние сообщения с искомым — чтобы вырезать фрагмент.
 */
export const page = Effect.fn("BuffSearch.page")(function* (input: { query: string; limit?: number; after?: string }) {
  const { db } = yield* Database.Service
  const limit = BuffSearch.limitOf(input.limit)
  const latest = sql<number>`max(${SessionMessageTable.time_created})`

  const candidates = Effect.fnUntraced(function* (after: ReturnType<typeof BuffSearch.cursorOf>, count: number) {
    const chats = db
      .select({
        sessionID: SessionMessageTable.session_id,
        title: SessionTable.title,
        directory: SessionTable.directory,
        latest,
        count: sql<number>`count(*)`,
      })
      .from(SessionMessageTable)
      .innerJoin(SessionTable, eq(SessionTable.id, SessionMessageTable.session_id))
      .where(matching(input.query))
      .groupBy(SessionMessageTable.session_id)
    const rows = yield* (
      after
        ? chats.having(
            or(
              lt(latest, after.latest),
              and(eq(latest, after.latest), lt(SessionMessageTable.session_id, after.sessionID as never)),
            ),
          )
        : chats
    )
      .orderBy(desc(latest), desc(SessionMessageTable.session_id))
      .limit(count)
      .all()
      .pipe(Effect.orDie)
    return rows.map((row) => ({
      sessionID: String(row.sessionID),
      title: row.title ?? undefined,
      directory: row.directory ? String(row.directory) : undefined,
      latest: Number(row.latest),
      count: Number(row.count),
    }))
  })

  const hitsOf = Effect.fnUntraced(function* (chat: { sessionID: string }) {
    const rows = yield* db
      .select({
        id: SessionMessageTable.id,
        type: SessionMessageTable.type,
        time: SessionMessageTable.time_created,
        data: SessionMessageTable.data,
      })
      .from(SessionMessageTable)
      .innerJoin(SessionTable, eq(SessionTable.id, SessionMessageTable.session_id))
      .where(and(eq(SessionMessageTable.session_id, chat.sessionID as never), matching(input.query)))
      .orderBy(desc(SessionMessageTable.time_created), desc(SessionMessageTable.id))
      .limit(BuffSearch.PER_CHAT)
      .all()
      .pipe(Effect.orDie)
    return rows.map((row) => ({
      sessionID: chat.sessionID,
      messageID: String(row.id),
      role: row.type === "user" ? ("user" as const) : ("assistant" as const),
      time: Number(row.time),
      text: BuffSearch.texts({ ...(row.data as object), type: row.type }).join("\n"),
    }))
  })

  const results: BuffSearch.Result[] = []
  let after = BuffSearch.cursorOf(input.after)
  let next: string | null = null
  for (let round = 0; round < ROUNDS; round++) {
    const need = limit - results.length
    const found = yield* candidates(after, need + 1)
    const head = found.slice(0, need)
    const read = yield* Effect.forEach(head, (chat) => hitsOf(chat).pipe(Effect.map((hits) => ({ ...chat, hits }))))
    results.push(...BuffSearch.pageRows(read, input.query))
    const last = head.at(-1)
    next = found.length > need && last ? BuffSearch.cursorAfter(last) : null
    if (!next || results.length >= limit) break
    after = BuffSearch.cursorOf(next)
  }
  return { results, next }
})

export const register = Effect.fn("BuffSearch.register")(function* (ctx: Context) {
  const database = yield* Database.Service
  const { db } = database

  const search = Effect.fnUntraced(function* (query: string) {
    const rows = yield* db
      .select({
        id: SessionMessageTable.id,
        sessionID: SessionMessageTable.session_id,
        type: SessionMessageTable.type,
        time: SessionMessageTable.time_created,
        data: SessionMessageTable.data,
        title: SessionTable.title,
        directory: SessionTable.directory,
      })
      .from(SessionMessageTable)
      .innerJoin(SessionTable, eq(SessionTable.id, SessionMessageTable.session_id))
      .where(matching(query))
      .orderBy(desc(SessionMessageTable.time_created))
      .all()
      .pipe(Effect.orDie)
    const hits = rows.flatMap((row) => {
      const text = BuffSearch.texts({ ...(row.data as object), type: row.type }).join("\n")
      return text
        ? [
            {
              sessionID: String(row.sessionID),
              title: row.title ?? undefined,
              directory: row.directory ? String(row.directory) : undefined,
              messageID: String(row.id),
              role: row.type === "user" ? ("user" as const) : ("assistant" as const),
              time: Number(row.time),
              text,
            },
          ]
        : []
    })
    return BuffSearch.results(hits, query)
  })

  yield* ctx.rpc
    .register(BuffSearch.Rpc, {
      sessions: (input, call) => {
        const problem = BuffSearch.problem(input.query)
        return problem ? Effect.fail(call.error("invalid", BuffLocale.t(problem), {}) as never) : search(input.query)
      },
      page: (input, call) => {
        const problem = BuffSearch.problem(input.query)
        return problem
          ? Effect.fail(call.error("invalid", BuffLocale.t(problem), {}) as never)
          : page(input).pipe(Effect.provideService(Database.Service, database))
      },
    })
    .pipe(Effect.orDie)
})

export const Plugin = define<Database.Service | Scope.Scope>({
  id: "buff.search",
  effect: Effect.fn(function* (ctx) {
    yield* register(ctx)
  }),
})

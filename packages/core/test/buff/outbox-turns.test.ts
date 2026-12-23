// #562: строка очереди помечена провайдером своего хода; раннер шлёт всё.
import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { SqlClient } from "effect/unstable/sql/SqlClient"
import { EffectDrizzleSqlite } from "@opencode/core/database/drizzle"
import { BuffOutbox } from "../../src/buff/outbox"
import { BuffOutboxSender } from "../../src/buff/outbox-sender"

const run = <A, E>(effect: Effect.Effect<A, E, SqlClient>) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )

const makeDb = Effect.gen(function* () {
  const db = yield* EffectDrizzleSqlite.makeWithDefaults()
  yield* db.run(
    sql`create table session_v2 (id text primary key, title text, model text, cost real default 0, tokens_input integer default 0, tokens_output integer default 0, tokens_reasoning integer default 0, tokens_cache_read integer default 0, tokens_cache_write integer default 0)`,
  )
  yield* db.run(sql`create table session_message (id text primary key, session_id text, type text, data text)`)
  yield* db.run(sql`create table session_pending (id text primary key, session_id text, data text)`)
  yield* db.run(sql`create table event (id text primary key, aggregate_id text, type text, data text)`)
  yield* db.run(sql`create table kv (key text primary key, value text)`)
  yield* BuffOutbox.install(db, { skip: new Set() })
  return db
})

type Db = Effect.Success<typeof makeDb>

const model = (providerID: string) => JSON.stringify({ id: "m", providerID })
const assistant = (providerID: string, input: number, cost: number) =>
  JSON.stringify({
    model: { id: "m", providerID },
    tokens: { input, output: 1, reasoning: 0, cache: { read: 2, write: 0 } },
    cost,
  })

const session = (db: Db, id: string, providerID: string) =>
  db.run(sql`insert into session_v2 (id, title, model) values (${id}, 'секрет', ${model(providerID)})`)
const message = (db: Db, id: string, sessionID: string, type: string, data: string) =>
  db.run(sql`insert into session_message (id, session_id, type, data) values (${id}, ${sessionID}, ${type}, ${data})`)

const tags = (db: Db) =>
  db.all<{ tbl: string; key: string; provider: string | null }>(sql`select tbl, key, provider from buff_outbox order by seq`)

type Sent = { table: string; op: string; key: unknown; row: Record<string, unknown> }

const flush = (db: Db) =>
  Effect.gen(function* () {
    const sent: Sent[] = []
    yield* BuffOutboxSender.flush(db, {
      source: "/x/opencode.db",
      sink: { url: "http://api/engine/rows", headers: {} },
      batch: 100,
      post: (_url, _headers, body) => {
        sent.push(...JSON.parse(body).rows)
        return Promise.resolve({ ok: true, status: 200 })
      },
    })
    return sent
  })

test("строка очереди помечена провайдером своего хода", async () => {
  await run(
    Effect.gen(function* () {
      const db = yield* makeDb
      yield* session(db, "ses_a", "buff")
      yield* message(db, "u1", "ses_a", "user", JSON.stringify({ text: "привет" }))
      yield* message(db, "a1", "ses_a", "assistant", assistant("openrouter", 10, 0.1))
      yield* db.run(sql`insert into session_pending (id, session_id, data) values ('p1', 'ses_a', '{}')`)
      yield* db.run(sql`insert into event (id, aggregate_id, type, data) values ('e1', 'ses_a', 'x', '{}')`)
      yield* db.run(
        sql`insert into event (id, aggregate_id, type, data) values ('e2', 'ses_a', 'x', ${JSON.stringify({ model: { providerID: "ollama" } })})`,
      )
      yield* db.run(sql`insert into kv (key, value) values ('k', 'v')`)
      expect((yield* tags(db)).map((r) => [r.tbl, r.provider])).toEqual([
        ["session_v2", "buff"],
        ["session_message", "buff"],
        ["session_message", "openrouter"],
        ["session_pending", "buff"],
        ["event", "buff"],
        ["event", "ollama"],
        ["kv", null],
      ])
    }),
  )
})

test("чат без модели: ход помечен провайдером последнего ответа, без ответов — неизвестен", async () => {
  await run(
    Effect.gen(function* () {
      const db = yield* makeDb
      yield* db.run(sql`insert into session_v2 (id) values ('ses_n')`)
      yield* message(db, "u1", "ses_n", "user", "{}")
      yield* message(db, "a1", "ses_n", "assistant", assistant("openrouter", 1, 0))
      yield* message(db, "u2", "ses_n", "user", "{}")
      expect((yield* tags(db)).map((r) => r.provider)).toEqual([null, null, "openrouter", "openrouter"])
    }),
  )
})

test("раннер шлёт все ходы", async () => {
  await run(
    Effect.gen(function* () {
      const db = yield* makeDb
      yield* session(db, "ses_r", "fake")
      yield* message(db, "a1", "ses_r", "assistant", assistant("fake", 10, 0.1))
      const sent = yield* flush(db)
      expect(sent.map((r) => r.table)).toEqual(["session_v2", "session_message"])
    }),
  )
})

test("очередь прежней версии получает колонку провайдера и новые триггеры", async () => {
  await run(
    Effect.gen(function* () {
      const db = yield* EffectDrizzleSqlite.makeWithDefaults()
      yield* db.run(
        sql`create table buff_outbox (seq integer primary key autoincrement, tbl text not null, op text not null, key text not null, row text not null)`,
      )
      yield* db.run(sql`insert into buff_outbox (tbl, op, key, row) values ('kv', 'insert', '["old"]', '{}')`)
      yield* db.run(sql`create table buff_outbox_meta (tbl text primary key, signature text not null)`)
      yield* db.run(sql`create table session_v2 (id text primary key, model text)`)
      yield* db.run(sql`insert into buff_outbox_meta (tbl, signature) values ('session_v2', ${"id\u001fmodel\u001f|\u001fid"})`)
      yield* BuffOutbox.install(db, { skip: new Set() })
      yield* db.run(sql`insert into session_v2 (id, model) values ('ses_x', ${model("ollama")})`)
      expect((yield* tags(db)).map((r) => [r.tbl, r.provider])).toEqual([
        ["kv", null],
        ["session_v2", "ollama"],
      ])
    }),
  )
})

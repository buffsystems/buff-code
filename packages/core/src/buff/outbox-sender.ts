export * as BuffOutboxSender from "./outbox-sender.js"

import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database.js"
import { BuffOutbox } from "./outbox.js"

/**
 * Отправитель исходящей очереди (#439): забирает голову `buff_outbox`, шлёт её в склад одним
 * запросом и после подтверждения вычёркивает отправленное. Работает рядом с движком, но
 * независимо от него: запись в базу его не ждёт, отказ склада его не роняет — строки лежат
 * в очереди до следующей попытки, а пауза между попытками растёт, пока склад не ответит.
 */

type Db = Database.Interface["db"]

/** Куда и с какими заголовками уходят строки; заголовки несут контекст прогона. */
export type Sink = { url: string; headers: Record<string, string> }

export type Post = (url: string, headers: Record<string, string>, body: string) => Promise<{ ok: boolean; status: number }>

export type Outcome = { sent: number; delivered: boolean; more?: boolean }

/** Такт ожидания при пустой очереди: строка уходит не позже, чем через него. */
export const IDLE_MS = 200
/** Окно накопления после неполной пачки (#900): строки движка идут к складу пачками раз в
 *  полторы секунды, а не на каждое изменение — при 20 прогонах это ~10 запросов в секунду
 *  меньше. Полная пачка значит хвост в очереди — он едет без паузы. */
export const FLUSH_MS = 1500
/** Потолок паузы после отказов склада. */
export const MAX_PAUSE_MS = 30_000
/** Строк в одном запросе. */
export const BATCH = 200
/** Байт полезной нагрузки в одном запросе: по дороге к складу через шину сообщение
 *  ограничено мегабайтом. Строка крупнее лимита едет одна — целиком, не режется. */
export const MAX_BYTES = 512 * 1024

/** Голова пачки, укладывающаяся в лимит байт: хотя бы одна строка всегда. */
export function fit(rows: readonly BuffOutbox.Row[], maxBytes: number): BuffOutbox.Row[] {
  const out: BuffOutbox.Row[] = []
  let size = 0
  for (const r of rows) {
    size += r.row.length + 64
    if (out.length && size > maxBytes) break
    out.push(r)
  }
  return out
}

/** Одна попытка: голова очереди → склад → подтверждение. Чистая по отношению к сети: `post`
 *  передаётся снаружи, так что исход проверяется без сокета. */
export const flush = Effect.fn("BuffOutboxSender.flush")(function* (
  db: Db,
  options: { source: string; sink: Sink; batch: number; post: Post; maxBytes?: number },
) {
  const taken = yield* BuffOutbox.take(db, options.batch)
  const rows = fit(taken, options.maxBytes ?? MAX_BYTES)
  // За пачкой ещё строки: взята целиком или урезана по байтам — хвост едет без паузы (#900).
  const more = taken.length >= options.batch || rows.length < taken.length
  if (!rows.length) return { sent: 0, delivered: true } satisfies Outcome
  const seqs = rows.map((r) => r.seq)
  const body = JSON.stringify({
    source: options.source,
    rows: rows.map((r) => ({ seq: r.seq, table: r.tbl, op: r.op, key: parse(r.key), row: parse(r.row) })),
  })
  const headers = { "Content-Type": "application/json", ...options.sink.headers }
  const reply = yield* Effect.tryPromise(() => options.post(options.sink.url, headers, body)).pipe(
    Effect.orElseSucceed(() => ({ ok: false, status: 0 })),
  )
  if (!reply.ok) return { sent: 0, delivered: false } satisfies Outcome
  yield* BuffOutbox.ack(db, seqs)
  return { sent: rows.length, delivered: true, more } satisfies Outcome
})

/** Пауза до следующей попытки: ноль, пока за пачкой есть хвост; окно накопления FLUSH_MS после
 *  неполной пачки; такт ожидания при пустой очереди; растущая пауза после отказа. */
export function pause(outcome: Outcome, previous: number): number {
  if (outcome.delivered) return outcome.more ? 0 : outcome.sent > 0 ? FLUSH_MS : IDLE_MS
  return Math.min(MAX_PAUSE_MS, Math.max(IDLE_MS * 5, previous * 2))
}

/** Бесконечный цикл отправки — запускается форком в области видимости базы. Приёмник раннера
 *  задан окружением раз и навсегда. */
export const loop = Effect.fn("BuffOutboxSender.loop")(function* (db: Db, options: { source: string; sink: Sink }) {
  let wait = 0
  yield* Effect.logInfo("outbox: sender started", { source: options.source, url: options.sink.url })
  while (true) {
    const outcome = yield* flush(db, { ...options, batch: BATCH, post: postJson }).pipe(
      Effect.orElseSucceed(() => ({ sent: 0, delivered: false }) satisfies Outcome),
    )
    if (!outcome.delivered)
      yield* Effect.logWarning("outbox: the warehouse did not accept the batch", { url: options.sink.url })
    wait = pause(outcome, wait)
    if (wait > 0) yield* Effect.sleep(wait)
  }
})

/** Последняя отправка перед закрытием базы: процесс `buff run` завершается сразу за ответом,
 *  и хвост очереди иначе остался бы ждать следующего запуска. Ограничена по времени и по
 *  попыткам — закрытие не должно зависеть от склада; недоставленное остаётся в очереди. */
export const drain = Effect.fn("BuffOutboxSender.drain")(function* (
  db: Db,
  options: { source: string; sink: Sink; post?: Post },
) {
  for (let i = 0; i < 20; i++) {
    const outcome = yield* flush(db, {
      source: options.source,
      sink: options.sink,
      batch: BATCH,
      post: options.post ?? postJson,
    }).pipe(
      Effect.orElseSucceed(() => ({ sent: 0, delivered: false } satisfies Outcome)),
    )
    if (!outcome.delivered || outcome.sent === 0) return
  }
})

const postJson: Post = async (url, headers, body) => {
  const res = await fetch(url, { method: "POST", headers, body })
  if (!res.ok) console.error(`[outbox] ${url}: ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`)
  return { ok: res.ok, status: res.status }
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

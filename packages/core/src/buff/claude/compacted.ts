// Buff (autonomous-dev/cloud-front#1310): откуда продолжать сессию Claude Code, которую он сжал.
//
// После сжатия в сессии остаётся сводка, а сообщений до неё для `--resume-session-at` больше нет.
// Якорь же последнего шага чата остаётся до сжатия, если ход потом не закончился. Поэтому движок
// записывает, какой якорь какая сводка заменила.
export * as ClaudeCompacted from "./compacted.js"

import { Effect, Option, Schema } from "effect"
import type { KV } from "../../kv.js"

const PREFIX = "buff.claudeCompacted."

const Place = Schema.Struct({
  /** Сообщение, на котором кончалась история чата, когда Claude Code её сжал. */
  before: Schema.String,
  /** Сводка, с которой сессия продолжается вместо него. */
  summary: Schema.String,
})
export type Place = typeof Place.Type
const decode = Schema.decodeUnknownOption(Place)

export const remember = (kv: KV.Interface, session: string, place: Place) => kv.set(PREFIX + session, { ...place })

export const recall = (kv: KV.Interface, session: string) =>
  kv.get(PREFIX + session).pipe(Effect.map((value) => Option.getOrUndefined(decode(value))))

const LOST = /No message found with message\.uuid/i

/** Отказ Claude Code: сообщения, с которого его просили продолжить, в сессии нет. */
export const lost = (message: string) => LOST.test(message)

/**
 * Чем заменить пропавшее место. Конец сессии годится, только когда он и есть конец этого чата:
 * у отката и у ветки в нём лежит то, чего в чате нет, — им нужна новая сессия с пересказом.
 */
export const instead = (chat: string, anchor: { uuid?: string; owner?: string }, place: Place | undefined) =>
  anchor.owner === chat && (!place || place.before === anchor.uuid) ? "end" : "retell"

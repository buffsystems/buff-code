export * as BuffLongChatGate from "./long-chat-gate.js"

import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { Clock, DateTime, Effect } from "effect"
import type { Entry } from "@opencode/schema/config"
import type { Config } from "../config.js"
import type { Form } from "../form.js"
import type { KV } from "../kv.js"
import type { SessionMessage } from "../session/message.js"
import type { SessionSchema } from "../session/schema.js"
import { BuffLocale } from "./locale.js"

/**
 * Вопрос перед продолжением длинного чата после паузы (#1145). Поставщик модели уже сбросил
 * прочитанное начало разговора, и следующий запрос прочтёт его заново по полной цене. Человек
 * решает: сократить разговор до пересказа (плагин обрезки сжимает историю) или продолжить как есть.
 * Ответ приходит из любого клиента — окна, консоли, веба или телефона: это обычная форма вопроса.
 * С «больше не спрашивать» (#1157) ответ запоминается — для чата или во всех чатах — и дальше
 * применяется без вопроса.
 */
const settingsOf = (entries: readonly Entry[]) =>
  BuffLongChat.settings(entries.flatMap((entry) => (entry.type === "document" ? [entry.info.experimental] : [])))

export const due = Effect.fn("BuffLongChatGate.due")(function* (input: {
  readonly entries: readonly Entry[]
  readonly messages: readonly SessionMessage.Info[]
}) {
  const settings = settingsOf(input.entries)
  const answered = input.messages.findLast(
    (message): message is SessionMessage.Assistant => message.type === "assistant" && message.time.completed !== undefined,
  )
  if (!answered?.time.completed || !BuffLongChat.long(BuffLongChat.contextTokens(answered.tokens), settings)) return false
  return BuffLongChat.idle(DateTime.toEpochMillis(answered.time.completed), yield* Clock.currentTimeMillis, settings)
})

/** Где лежит ответ, запомненный для одного чата. */
export const key = (sessionID: SessionSchema.ID) => `buff.long-chat.${sessionID}`

/** Запомненный ответ: из настроек («во всех чатах»), иначе — для этого чата; нет — спросить. */
export const remembered = Effect.fn("BuffLongChatGate.remembered")(function* (input: {
  readonly entries: readonly Entry[]
  readonly kv: KV.Interface
  readonly sessionID: SessionSchema.ID
}) {
  const pause = settingsOf(input.entries).pause
  if (pause !== "ask") return pause
  const value = yield* input.kv.get(key(input.sessionID))
  return value === BuffLongChat.COMPRESS || value === BuffLongChat.CONTINUE ? value : undefined
})

/** Задать вопрос и запомнить ответ, если так просили; `true` — человек выбрал сократить разговор. */
export const ask = Effect.fn("BuffLongChatGate.ask")(function* (input: {
  readonly forms: Form.Interface
  readonly kv: KV.Interface
  readonly config: Pick<Config.Interface, "update">
  readonly sessionID: SessionSchema.ID
}) {
  const state = yield* input.forms
    .ask({
      sessionID: input.sessionID,
      title: BuffLocale.t("Long chat"),
      metadata: { kind: "question", buffLongChat: true, [BuffLongChat.REMEMBERS]: true },
      fields: BuffLongChat.fields(BuffLocale.t),
    })
    .pipe(Effect.orDie)
  // Закрытый без ответа вопрос — продолжить как есть: сообщение человека не теряется, и ничего не запоминается.
  if (state.status !== "answered") return false
  const answer = BuffLongChat.answerOf(state.answer)
  const remember = BuffLongChat.remembered(state.answer).remember
  if (remember === "chat") yield* input.kv.set(key(input.sessionID), answer)
  if (remember === "always" && input.config.update)
    yield* input.config
      .update({ experimental: { long_chat_pause: answer } })
      .pipe(Effect.catch((error) => Effect.logWarning("failed to remember the long-chat answer", { error })))
  return answer === BuffLongChat.COMPRESS
})

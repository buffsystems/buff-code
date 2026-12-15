export * as BuffLongChatGate from "./long-chat-gate.js"

import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { Clock, DateTime, Effect } from "effect"
import type { Entry } from "@opencode/schema/config"
import type { Form } from "../form.js"
import type { SessionMessage } from "../session/message.js"
import type { SessionSchema } from "../session/schema.js"
import { BuffLocale } from "./locale.js"

/**
 * Вопрос перед продолжением длинного чата после паузы (#1145). Поставщик модели уже сбросил
 * прочитанное начало разговора, и следующий запрос прочтёт его заново по полной цене. Человек
 * решает: сократить разговор до пересказа (плагин обрезки сжимает историю) или продолжить как есть.
 * Ответ приходит из любого клиента — окна, консоли, веба или телефона: это обычная форма вопроса.
 */
export const due = Effect.fn("BuffLongChatGate.due")(function* (input: {
  readonly entries: readonly Entry[]
  readonly messages: readonly SessionMessage.Info[]
}) {
  const settings = BuffLongChat.settings(
    input.entries.flatMap((entry) => (entry.type === "document" ? [entry.info.experimental] : [])),
  )
  const answered = input.messages.findLast(
    (message): message is SessionMessage.Assistant => message.type === "assistant" && message.time.completed !== undefined,
  )
  if (!answered?.time.completed || !BuffLongChat.long(BuffLongChat.contextTokens(answered.tokens), settings)) return false
  return BuffLongChat.idle(DateTime.toEpochMillis(answered.time.completed), yield* Clock.currentTimeMillis, settings)
})

/** Задать вопрос; `true` — человек выбрал сократить разговор. */
export const ask = Effect.fn("BuffLongChatGate.ask")(function* (forms: Form.Interface, sessionID: SessionSchema.ID) {
  const state = yield* forms
    .ask({
      sessionID,
      title: BuffLocale.t("Long chat"),
      metadata: { kind: "question", buffLongChat: true },
      fields: BuffLongChat.fields(BuffLocale.t),
    })
    .pipe(Effect.orDie)
  // Закрытый без ответа вопрос — продолжить как есть: сообщение человека не теряется.
  return state.status === "answered" && BuffLongChat.compress(state.answer)
})


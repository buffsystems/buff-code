export * as BuffImprove from "./buff-improve.js"

import { Schema } from "effect"
import { define } from "./rpc.js"

/**
 * «Помочь улучшить модель» (#1237): человек сам передаёт чаты целиком, чтобы модели Buff на них
 * учились. Здесь — что видят окно, консоль, телефон и веб; работу ведёт служба машины
 * (`core/src/buff/improve-service.ts`): список, отправка в фоне, повтор, удаление.
 */

export const Status = Schema.Struct({
  /** Передать чаты с этой машины можно: служба запущена, сервер их принимает. */
  available: Schema.Boolean,
  /** Пора показать предложение: набралось достаточно новых чатов, и человек не отказывался. */
  offer: Schema.Boolean,
  /** «Не буду делиться»: само предложение не показывается, пока человек не включит его. */
  off: Schema.Boolean,
  /** Чаты передаются от аккаунта; без входа удалить их можно только с этой машины. */
  signedIn: Schema.Boolean,
  /** Через сколько новых чатов предложение показывается снова — число сервера. */
  every: Schema.Number,
})
export type Status = typeof Status.Type

/** Чат, который можно передать. */
export const Chat = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** Имя проекта; null — чат вне проектов. */
  project: Schema.NullOr(Schema.String),
  /** Когда в чате последний раз писали, эпоха в мс. */
  updated: Schema.Number,
  /** Уже передан, но с тех пор изменился. */
  changed: Schema.Boolean,
})
export type Chat = typeof Chat.Type

/** Чат, который человек передал: ушёл, уходит или ждёт следующей попытки. */
export const Sent = Schema.Struct({
  id: Schema.String,
  /** Машина, с которой он передан: у аккаунта их может быть несколько. */
  machine: Schema.String,
  title: Schema.String,
  state: Schema.Literals(["sent", "sending", "waiting"]),
  /** Передан — когда; ждёт — когда следующая попытка. Эпоха, мс. */
  at: Schema.NullOr(Schema.Number),
})
export type Sent = typeof Sent.Type

/** Ответ на предложение: «позже» и «нет»; `on` — снова предлагать (в настройках). */
export const Answer = Schema.Literals(["later", "no", "on"])
export type Answer = typeof Answer.Type

const portable = Schema.toStandardSchemaV1
const Nothing = portable(Schema.Undefined)
const Done = portable(Schema.Struct({}))
const Failures = { refused: portable(Schema.Struct({})) }

export const Rpc = define({
  id: "buff.improve",
  methods: {
    status: { input: Nothing, output: portable(Status), errors: Failures },
    chats: { input: Nothing, output: portable(Schema.Array(Chat)), errors: Failures },
    answer: { input: portable(Schema.Struct({ answer: Answer })), output: Done, errors: Failures },
    /** Согласие: эти чаты, как они есть сейчас. Отправка идёт в фоне. */
    send: { input: portable(Schema.Struct({ chats: Schema.Array(Schema.String) })), output: Done, errors: Failures },
    sent: { input: Nothing, output: portable(Schema.Array(Sent)), errors: Failures },
    remove: {
      input: portable(Schema.Struct({ id: Schema.String, machine: Schema.String })),
      output: Done,
      errors: Failures,
    },
    removeAll: { input: Nothing, output: Done, errors: Failures },
  },
  events: { changed: { schema: portable(Schema.Struct({})) } },
})

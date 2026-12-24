export * as BuffNews from "./buff-news.js"

import { Schema } from "effect"
import { define } from "./rpc.js"

/**
 * Письма о возможностях Buff Code (#978): человек сам подписывает свою почту в окне или в консоли и
 * подтверждает её кнопкой из письма. Аккаунт не нужен. Состояние хранит сервер, машина помнит свой ключ
 * и закрытое предложение (`core/src/buff/news/news.ts`).
 */

/** Предложить ли подписку само: один раз, пока человек не подписался и не закрыл предложение. */
export const Offer = Schema.Struct({
  show: Schema.Boolean,
  /** Почта аккаунта, если вход выполнен: её подставляют в поле. */
  suggest: Schema.NullOr(Schema.String),
  /** Политика обработки данных на языке Buff Code. */
  policy: Schema.String,
})
export type Offer = typeof Offer.Type

export const Status = Schema.Struct({
  /** Сервер рассылает письма. */
  open: Schema.Boolean,
  /** `pending` — ждём кнопку из письма, `off` — отписан, `undelivered` — адрес не принимает письма. */
  state: Schema.Literals(["none", "pending", "active", "off", "undelivered"]),
  email: Schema.NullOr(Schema.String),
  suggest: Schema.NullOr(Schema.String),
  policy: Schema.String,
})
export type Status = typeof Status.Type

export const Source = Schema.Literals(["window", "console"])
export type Source = typeof Source.Type

/** `sent` — письмо с кнопкой ушло, `recent` — ушло недавно, второе пока не шлём, `bad` — это не почта. */
export const Asked = Schema.Struct({ result: Schema.Literals(["sent", "recent", "bad", "closed"]) })
export type Asked = typeof Asked.Type

const portable = Schema.toStandardSchemaV1
const Nothing = portable(Schema.Undefined)
const Done = portable(Schema.Struct({}))
const Failures = { refused: portable(Schema.Struct({})) }

export const Rpc = define({
  id: "buff.news",
  methods: {
    offer: { input: Nothing, output: portable(Offer), errors: Failures },
    close: { input: Nothing, output: Done, errors: Failures },
    status: { input: Nothing, output: portable(Status), errors: Failures },
    ask: {
      input: portable(Schema.Struct({ email: Schema.String, source: Source })),
      output: portable(Asked),
      errors: Failures,
    },
    switch: { input: portable(Schema.Struct({ on: Schema.Boolean })), output: Done, errors: Failures },
  },
  events: { changed: { schema: portable(Schema.Struct({})) } },
})

// --- слова: одни для окна и консоли; переводит экран (#472) ------------------------------------

export const WORDS = {
  settings: "Letters about features",
  title: "Letters about what Buff Code can do",
  text: "Real tasks with short films: what to type in the chat and what comes out. Seven letters in the first month, then one every two weeks.",
  consent: "By subscribing you agree to receive these letters. You can unsubscribe in any of them.",
  policy: "Personal data policy",
  subscribe: "Subscribe",
  unsubscribe: "Unsubscribe",
  resume: "Subscribe again",
  again: "Send the letter again",
  other: "Use another address",
  close: "Hide the offer of letters",
  closed: "The letters are not available right now.",
  confirm: "We sent a letter to {email}. Press the button in it, and the first letter about Buff Code comes right away.",
  recent: "The letter to {email} was sent a few minutes ago. Look for it in the inbox and in spam.",
  bad: "This does not look like an email address. Check it and try again.",
  pending: "Waiting for you to press the button in the letter sent to {email}.",
  active: "The letters go to {email}.",
  off: "You unsubscribed. No letters are sent.",
  undelivered: "Letters to {email} are not delivered. Check the address or use another one.",
} as const

/** Что сказать после просьбы подписать адрес. */
export const answered = (result: Asked["result"]): string =>
  result === "sent" ? WORDS.confirm : result === "recent" ? WORDS.recent : result === "bad" ? WORDS.bad : WORDS.closed

/** Подписка, как о ней говорят настройки; подписываться ещё не просили — ничего. */
export const said = (status: Pick<Status, "open" | "state">): string | undefined =>
  !status.open && status.state === "none" ? WORDS.closed : status.state === "none" ? undefined : WORDS[status.state]

export * as BuffInvite from "./buff-invite.js"

import { Schema } from "effect"
import { define } from "./rpc.js"

/**
 * «Пригласить друга» в Buff Code (#976): раздел человека — ссылка и код, имя для друга, письмо,
 * список приглашённых и скидки, код друга, пока его ещё можно ввести. Правила и числа — службы
 * (скидку и прочее задаёт оператор); здесь — как прочитать её ответ, одинаково в окне и в ядре.
 */

export const State = Schema.Literals(["sent", "joined", "paid"])
export type State = typeof State.Type

export const Invited = Schema.Struct({
  /** Маска адреса; null — «Друг по ссылке». */
  who: Schema.NullOr(Schema.String),
  at: Schema.String,
  state: State,
})
export type Invited = typeof Invited.Type

export const Info = Schema.Struct({
  /** Программа включена и есть ссылка; выключена — ни ссылки, ни писем. */
  on: Schema.Boolean,
  discountRub: Schema.Number,
  lettersLeft: Schema.Number,
  link: Schema.NullOr(Schema.String),
  code: Schema.String,
  name: Schema.NullOr(Schema.String),
  ownMasked: Schema.NullOr(Schema.String),
  invited: Schema.Array(Invited),
  /** Неиспользованные скидки человека, ₽ каждая. */
  discounts: Schema.Array(Schema.Number),
  /** Кто пригласил — именем, которое он выбрал; null — никто. */
  inviter: Schema.NullOr(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
  /** Пригласившего нет и оплаты не было: код друга ещё можно ввести. */
  mayEnterCode: Schema.Boolean,
})
export type Info = typeof Info.Type

export const SendResult = Schema.Literals(["sent", "bad", "own", "repeat", "day_limit", "name_missing", "off"])
export type SendResult = typeof SendResult.Type
export const CodeResult = Schema.Literals(["ok", "not_found", "own", "already", "paid", "known_address"])
export type CodeResult = typeof CodeResult.Type

type Reply = Record<string, unknown>
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0)
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null)
const rec = (v: unknown): Reply | null => (typeof v === "object" && v !== null ? (v as Reply) : null)
const STATES: readonly string[] = State.literals

/** Ответ службы на `invite_info` и `invite_link_renew` → раздел человека. */
export function info(r: Reply): Info {
  const inviter = rec(r.inviter)
  return {
    on: r.on === true,
    discountRub: num(r.discount_rub),
    lettersLeft: num(r.letters_left),
    link: text(r.link),
    code: String(r.code ?? ""),
    name: text(r.name),
    ownMasked: text(r.own_masked),
    invited: (Array.isArray(r.invited) ? r.invited : []).flatMap((v: unknown) => {
      const i = rec(v)
      return i && typeof i.at === "string" && STATES.includes(String(i.state))
        ? [{ who: text(i.who), at: i.at, state: i.state as State }]
        : []
    }),
    discounts: Array.isArray(r.discounts) ? r.discounts.filter((d): d is number => typeof d === "number") : [],
    inviter: inviter ? { name: text(inviter.name) } : null,
    mayEnterCode: r.may_enter_code === true,
  }
}

const sendResults: readonly string[] = SendResult.literals
const codeResults: readonly string[] = CodeResult.literals

/** Ответ на письмо: исход и, для повтора, дата прежнего. Неизвестный исход — «не дошло». */
export function sent(r: Reply): { result: SendResult; date: string | null } {
  const result = String(r.result)
  return { result: sendResults.includes(result) ? (result as SendResult) : "bad", date: text(r.date) }
}

/** Ответ на код друга: исход и имя пригласившего. */
export function entered(r: Reply): { result: CodeResult; name: string | null } {
  const result = String(r.result)
  return { result: codeResults.includes(result) ? (result as CodeResult) : "not_found", name: text(r.name) }
}

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
const CODE = new RegExp(`^[${ALPHABET}]{8}$`)

/** Код, как его ввели или вставили — с пробелами, дефисом, строчными, целой ссылкой — или null. */
export function code(raw: string): string | null {
  const tail = raw.includes("/i/") ? raw.slice(raw.lastIndexOf("/i/") + 3) : raw
  const bare = tail.split(/[?#]/)[0]!.replace(/[\s-]/g, "").toUpperCase()
  return CODE.test(bare) ? `${bare.slice(0, 4)}-${bare.slice(4)}` : null
}

const portable = Schema.toStandardSchemaV1
const Reason = portable(Schema.Struct({}))
const errors = { signed_out: Reason, unreachable: Reason }

export const Rpc = define({
  id: "buff.invite",
  methods: {
    /** Раздел того, кто вошёл в аккаунт Buff. */
    info: { input: portable(Schema.Undefined), output: portable(Info), errors },
    /** Имя, которым человек представлен другу; отказ — `saved: false`. */
    name: {
      input: portable(Schema.Struct({ name: Schema.String })),
      output: portable(Schema.Struct({ saved: Schema.Boolean, name: Schema.NullOr(Schema.String) })),
      errors,
    },
    /** Новая ссылка и код вместо прежних. */
    renew: { input: portable(Schema.Undefined), output: portable(Info), errors },
    /** Письмо другу. */
    send: {
      input: portable(Schema.Struct({ email: Schema.String })),
      output: portable(Schema.Struct({ result: SendResult, date: Schema.NullOr(Schema.String) })),
      errors,
    },
    /** Код друга, введённый после регистрации. */
    code: {
      input: portable(Schema.Struct({ code: Schema.String })),
      output: portable(Schema.Struct({ result: CodeResult, name: Schema.NullOr(Schema.String) })),
      errors,
    },
  },
  events: {},
})

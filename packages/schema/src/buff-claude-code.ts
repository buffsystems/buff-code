export * as BuffClaudeCode from "./buff-claude-code.js"

import { Schema } from "effect"
import { BuffFolder } from "./buff-folder.js"
import type { BuffI18n } from "./buff-i18n.js"
import { BuffSubscription } from "./buff-subscription.js"
import { define } from "./rpc.js"

/**
 * Claude Code, установленный у человека, как модели Buff Code (#1174). Buff Code запускает его
 * программу `claude` как есть: вход в неё — её собственными средствами, ключей входа Buff Code не
 * читает и не хранит. Здесь — что о нём знают все клиенты (окно, консоль, телефон): состояние,
 * лимиты плана, запущенные сессии и слова, которыми это сказано.
 */

/** Провайдер, чьи модели ведёт `claude`: `claude-code/<модель>`. */
export const PROVIDER = "claude-code"

/** Не установлен; установлен, но выключен человеком (#1203); входа нет; вход есть. */
export const State = Schema.Literals(["missing", "off", "signed-out", "signed-in"])
export type State = typeof State.Type

/** Окно лимита плана — тем же видом, что окна подписки Buff: показывают его одни и те же слова и полосы. */
export const Window = BuffSubscription.Window
export type Window = typeof Window.Type

export const Status = Schema.Struct({
  state: State,
  /** Версия установленного Claude Code. */
  version: Schema.optional(Schema.String),
  /** Чем человек вошёл: `claude.ai` — подпиской, иначе ключом API или через облако. */
  method: Schema.optional(Schema.String),
  /** План подписки, как его назвал Claude Code (`pro`, `max`, …). */
  plan: Schema.optional(Schema.String),
  /** До какого времени действует вход (ISO); неизвестно — нет. */
  expires: Schema.optional(Schema.String),
  /** Окна лимитов плана (`5h`, `week`, …); на части планов пятичасового нет; Claude Code их не назвал — пусто. */
  windows: Schema.Array(Window),
  /** В окружении задан ключ API: запросы оплачиваются по нему, а не из лимитов плана. */
  apiKey: Schema.Boolean,
})
export type Status = typeof Status.Type

/** Сессия Claude Code, запущенная на этом компьютере не из Buff Code. */
export const Running = Schema.Struct({
  pid: Schema.Number,
  session: Schema.String,
  directory: Schema.String,
  name: Schema.optional(Schema.String),
  /** Занята ходом или ждёт. */
  busy: Schema.Boolean,
  /** Когда запущена, мс. */
  started: Schema.optional(Schema.Number),
})
export type Running = typeof Running.Type

const portable = Schema.toStandardSchemaV1

export const Rpc = define({
  id: "buff.claude-code",
  methods: {
    /** Состояние как есть сейчас; `refresh` — спросить Claude Code заново (вход, лимиты). */
    status: {
      input: portable(Schema.Struct({ refresh: Schema.optional(Schema.Boolean) })),
      output: portable(Status),
    },
    /** Сессии Claude Code, запущенные на компьютере не из Buff Code. */
    running: {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Struct({ sessions: Schema.Array(Running) })),
    },
    /**
     * Продолжить такую сессию в Buff Code: её разговор приходит чатом, который Claude Code ведёт
     * дальше ответвлением; сама сессия остаётся как была. Сессии не нашлось — чата нет.
     */
    continue: {
      input: portable(Schema.Struct({ session: Schema.String })),
      output: portable(Schema.Struct({ sessionID: Schema.optional(Schema.String) })),
    },
    /** Остановить такую сессию; её разговор остаётся у Claude Code. */
    stop: {
      input: portable(Schema.Struct({ pid: Schema.Number })),
      output: portable(Schema.Struct({ stopped: Schema.Boolean })),
    },
    /** Включить или выключить его модели в Buff Code (#1203); сам Claude Code остаётся как был. */
    enable: { input: portable(Schema.Struct({ enabled: Schema.Boolean })), output: portable(Schema.Undefined) },
  },
  events: { changed: { schema: portable(Schema.Struct({})) } },
})

// --- правила -------------------------------------------------------------------------------

/**
 * Можно ли сменить модель чата на `target`. Разговор Claude Code хранит у себя: чат, начатый другой
 * моделью, ему не передать — на Claude Code переключается только чат без сообщений или тот, чей
 * последний ответ дал сам Claude Code (`resumable`: чат перенесён из Claude Code, или с его модели
 * ушли и ещё не получили ответа другой). С Claude Code на любую модель — можно, и между его
 * моделями тоже.
 */
export function switchRefused(input: {
  readonly current: string | undefined
  readonly target: string
  readonly started: boolean
  readonly resumable?: boolean
}): boolean {
  return input.target === PROVIDER && input.current !== PROVIDER && input.started && input.resumable !== true
}

/** Последний ответ модели в чате дал Claude Code: он знает, откуда продолжить. */
export function resumable(
  messages: ReadonlyArray<{ readonly type: string; readonly providerState?: Record<string, unknown> }>,
): boolean {
  return typeof messages.findLast((message) => message.type === "assistant")?.providerState?.session === "string"
}

/** Скоро ли истечёт вход: меньше трёх суток. */
export const EXPIRES_SOON_MS = 3 * 24 * 60 * 60 * 1000
export function expiresSoon(status: Pick<Status, "state" | "expires">, now: number): boolean {
  if (status.state !== "signed-in" || !status.expires) return false
  const at = Date.parse(status.expires)
  return Number.isFinite(at) && at - now < EXPIRES_SOON_MS
}

// --- слова ---------------------------------------------------------------------------------

/** Подпись у моделей в списках: чем они работают. */
export const NOTE = "Runs through Claude Code installed on this computer"
/** Коротко, рядом с именем провайдера в списке моделей. */
export const TAG = "through the CLI"
export const NEW_CHAT_ONLY = "only in a new chat"
export const NOT_SIGNED_IN = "not signed in"
export const NO_MODES = "A chat Claude Code runs has no Buff Code agents or work modes: Claude Code works by its own."
export const NO_COMPACT =
  "Claude Code keeps and shortens its conversation itself: «Compact chat» does not apply to this chat."
export const SWITCH_REFUSED = "A chat that has already started cannot be switched to Claude Code. Start a new chat."
export const MISSING = "Claude Code is not installed on this computer"
export const SIGNED_OUT = "Not signed in to Claude Code. Run claude in a terminal and sign in there."
export const SIGNED_IN = "Signed in"
export const OFF = "Switched off: its models are not offered, and Buff Code does not start it"
export const USE = "Use Claude Code in Buff Code"
export const EXPIRES_SOON = "The sign-in to Claude Code expires soon. Run claude in a terminal and sign in again."
export const API_KEY = "ANTHROPIC_API_KEY is set: Claude Code bills requests to that key, not to the plan limits"

/**
 * Подпись модели в списке выбора: чей это провайдер и — для Claude Code — что модель работает через
 * его программу, а в начатом чате другой модели — что выбрать её можно только в новом чате. Пока
 * в Claude Code не вошли, подпись говорит об этом: модель в списке есть, но ход она не начнёт.
 */
export function modelHint(
  provider: { readonly id: string; readonly name: string },
  refused: boolean,
  t: BuffI18n.T,
  signedOut = false,
): string {
  if (provider.id !== PROVIDER) return provider.name
  return `${provider.name} · ${t(refused ? NEW_CHAT_ONLY : signedOut ? NOT_SIGNED_IN : TAG)}`
}

/** Платный расход сверх лимитов плана — так его окно называет сам Claude Code (#1239). */
const EXTRA = "extra_usage"

/** Окно лимита словами: недельное окно отдельной модели названо вместе с ней. */
export function windowLabel(id: string, t: BuffI18n.T): string {
  if (id === EXTRA) return t("Extra usage")
  if (!id.startsWith("week:")) return BuffSubscription.windowLabel(id, t)
  return `${BuffSubscription.windowLabel("week", t)} · ${id.slice("week:".length)}`
}

/** Окна по важности (#1239): сначала лимиты плана, самое занятое первым; расход сверх плана — после них. */
const ranked = (windows: readonly Window[]): readonly Window[] =>
  windows.toSorted((a, b) => Number(a.id === EXTRA) - Number(b.id === EXTRA) || b.usedPct - a.usedPct)

/**
 * Строка о Claude Code у поля ввода чата на его модели: его нет, входа нет или он скоро истечёт —
 * иначе самое занятое окно лимита плана; сказать нечего — `undefined`.
 */
export function chatLabel(status: Status, now: number, t: BuffI18n.T): string | undefined {
  if (status.state === "missing") return t("Claude Code: not installed")
  if (status.state === "off") return t("Claude Code: switched off")
  if (status.state !== "signed-in") return t("Claude Code: not signed in")
  if (expiresSoon(status, now)) return t("Claude Code: sign in again soon")
  return shortLabel(status, t)
}

/** Самое занятое окно плана — коротко, для строки у поля ввода: «неделя · 30%»; окон нет — нечего сказать. */
export function shortLabel(status: Pick<Status, "state" | "windows">, t: BuffI18n.T): string | undefined {
  if (status.state !== "signed-in") return undefined
  const busiest = ranked(status.windows)[0]
  if (!busiest) return undefined
  return `${windowShort(busiest.id, t)} · ${t("{pct}%", { pct: busiest.usedPct })}`
}

function windowShort(id: string, t: BuffI18n.T): string {
  if (id === "5h") return t("5 h")
  if (id === EXTRA) return t("extra usage")
  return id.startsWith("week") ? t("week") : id
}

/**
 * Claude Code, как его показывает телефон: слова — машины, на языке телефона, те же, что в окне;
 * телефон их только раскладывает. `chat` — строка у поля ввода чата на модели Claude Code, когда
 * есть что сказать: его нет, входа нет, вход истекает, окно лимита на исходе или исчерпано.
 * Отправку строка не закрывает: сменить модель чата человек может всегда, а о лимите говорит сам
 * Claude Code — он же знает, когда снова пустит.
 */
export interface PhoneView {
  readonly state: State
  readonly line: string
  readonly version?: string
  readonly expires?: string
  readonly warn: readonly string[]
  readonly notes: readonly string[]
  readonly windows: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly usedPct: number
    readonly used: string
    readonly reset: string
    readonly tone: BuffSubscription.Tone
  }>
  readonly about: string
  readonly chat?: { readonly text: string; readonly lead?: string }
}

/** Под строкой у поля ввода: что сделать. Саму беду называет строка — здесь её не повторяют. */
export const CHAT_MISSING =
  "Install Claude Code on the computer and sign in there, or choose another model for the chat."
export const CHAT_OFF = "Switch Claude Code on in the provider settings, or choose another model for the chat."
export const CHAT_SIGN_IN = "Run claude in a terminal on the computer and sign in there."
export const CHAT_SIGN_IN_AGAIN = "Run claude in a terminal on the computer and sign in again."

export const ABOUT =
  "Its models are in the model list while Claude Code is installed. Buff Code starts your own Claude Code and never reads or keeps its sign-in."

export function phoneView(status: Status, now: number, t: BuffI18n.T, intl: string): PhoneView {
  const signedIn = status.state === "signed-in"
  const until = signedIn && status.expires ? new Date(status.expires) : undefined
  const soon = expiresSoon(status, now)
  const pressing = signedIn
    ? ranked(status.windows).find((window) => BuffSubscription.windowTone(window, {}) !== "ok")
    : undefined
  const reset = (window: Window) => BuffSubscription.resetLabel(window, now, t)
  const chat = (): PhoneView["chat"] => {
    const text = chatLabel(status, now, t)
    if (status.state === "missing") return { text: text!, lead: t(CHAT_MISSING) }
    if (status.state === "off") return { text: text!, lead: t(CHAT_OFF) }
    if (!signedIn) return { text: text!, lead: t(CHAT_SIGN_IN) }
    if (soon) return { text: text!, lead: t(CHAT_SIGN_IN_AGAIN) }
    if (!pressing) return undefined
    const label = windowLabel(pressing.id, t)
    const head =
      pressing.usedPct >= 100
        ? t("{window} is used up", { window: label })
        : t("{window}: {used}", { window: label, used: BuffSubscription.usedLabel(pressing, t) })
    const lead = reset(pressing)
    return { text: `Claude Code — ${head}`, ...(lead ? { lead } : {}) }
  }
  const said = chat()
  return {
    state: status.state,
    line: describe(status, t),
    ...(status.version ? { version: t("version {version}", { version: status.version }) } : {}),
    ...(until && !Number.isNaN(until.getTime())
      ? {
          expires: t("Sign-in valid until {date}", {
            date: new Intl.DateTimeFormat(intl, { dateStyle: "medium" }).format(until),
          }),
        }
      : {}),
    warn: soon ? [t(EXPIRES_SOON)] : [],
    notes: status.apiKey ? [t(API_KEY)] : [],
    windows: signedIn
      ? status.windows.map((window) => ({
          id: window.id,
          label: windowLabel(window.id, t),
          usedPct: window.usedPct,
          used: BuffSubscription.usedLabel(window, t),
          reset: reset(window) ?? t("not started yet"),
          tone: BuffSubscription.windowTone(window, {}),
        }))
      : [],
    about: t(ABOUT),
    ...(said ? { chat: said } : {}),
  }
}

/** Папка сессии — её именем, когда своего имени у сессии нет. */
export const folder = BuffFolder.nameOf

/** Состояние одной строкой — для настроек провайдера. */
export function describe(status: Status, t: BuffI18n.T): string {
  if (status.state === "missing") return t(MISSING)
  if (status.state === "off") return t(OFF)
  if (status.state === "signed-out") return t(SIGNED_OUT)
  const how = status.method === "claude.ai" && status.plan ? t("plan {plan}", { plan: status.plan }) : status.method
  return [t(SIGNED_IN), how].filter(Boolean).join(" · ")
}

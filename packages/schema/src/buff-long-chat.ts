export * as BuffLongChat from "./buff-long-chat.js"

import { BuffI18n } from "./buff-i18n.js"
import type { ConfigExperimental } from "./config/experimental.js"

/**
 * Длинный чат (#1145). Поставщик модели хранит прочитанное начало разговора недолго (у OpenAI —
 * около 30 минут) и сбрасывает его, когда меняется начало запроса. Продолжение длинного чата после
 * паузы и смена режима посреди него поэтому стоят дорого: весь разговор читается заново по полной
 * цене. Перед этим человека предупреждаем — одинаково в окне, консоли, вебе и на телефоне.
 * Пороги — в разделе `experimental` настроек Buff Code.
 */
export interface Settings {
  /** Предупреждать ли вообще. */
  readonly warnings: boolean
  /** С какого размера контекста, в токенах, чат считается длинным. */
  readonly tokens: number
  /** Через сколько минут без ответа продолжение считается продолжением после паузы. */
  readonly idleMinutes: number
  /** Сколько токенов каждого сообщения человека сжатие сохраняет дословно. */
  readonly userMessageTokens: number
  /** Что делать после перерыва (#1157): спросить или молча применить запомненный ответ. */
  readonly pause: Pause
}

/** Ответ на вопрос после перерыва, запомненный «больше не спрашивать», или `ask` — спрашивать. */
export type Pause = "ask" | Answer
export type Answer = typeof COMPRESS | typeof CONTINUE

export const DEFAULTS: Settings = {
  warnings: true,
  tokens: 100_000,
  idleMinutes: 30,
  userMessageTokens: 2000,
  pause: "ask",
}

type Experimental = Pick<
  ConfigExperimental.Info,
  | "long_chat_warnings"
  | "long_chat_tokens"
  | "long_chat_idle_minutes"
  | "long_chat_pause"
  | "compress_user_message_tokens"
>

/** Настройки из разделов `experimental` от младшего к старшему: каждый ключ берётся из старшего, где он есть. */
export function settings(sections: ReadonlyArray<Experimental | undefined>): Settings {
  const pick = <K extends keyof Experimental>(key: K) =>
    sections.findLast((section) => section?.[key] !== undefined)?.[key]
  return {
    warnings: pick("long_chat_warnings") ?? DEFAULTS.warnings,
    tokens: pick("long_chat_tokens") ?? DEFAULTS.tokens,
    idleMinutes: pick("long_chat_idle_minutes") ?? DEFAULTS.idleMinutes,
    userMessageTokens: pick("compress_user_message_tokens") || DEFAULTS.userMessageTokens,
    pause: pick("long_chat_pause") ?? DEFAULTS.pause,
  }
}

/** Чат длинный, и о нём предупреждаем: предупреждения включены, контекст не меньше порога. */
export function long(contextTokens: number, settings: Settings): boolean {
  return settings.warnings && contextTokens >= settings.tokens
}

type Usage = {
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cache: { readonly read: number; readonly write: number }
}

/** Размер контекста по расходу последнего ответа: всё, что модель прочла и написала. */
export function contextTokens(tokens: Usage | undefined): number {
  if (!tokens) return 0
  return tokens.input + tokens.cache.read + tokens.cache.write + tokens.output + tokens.reasoning
}

/** Последний ответ модели был давно: прочитанное начало разговора у поставщика уже сброшено. */
export function idle(lastAnswered: number | undefined, now: number, settings: Settings): boolean {
  return lastAnswered !== undefined && now - lastAnswered >= settings.idleMinutes * 60_000
}

export const FIELD = "q0"
export const COMPRESS = "compress"
export const CONTINUE = "continue"

/**
 * «Больше не спрашивать» (#1157): ответ на вопрос может нести, надолго запомнить выбранный ответ —
 * в этом чате или во всех. Это не поле формы: клиенты, которые об этом не знают, его не показывают
 * и не присылают — тогда вопрос задаётся снова, как раньше.
 */
export const REMEMBER = "remember"
export type Remember = "chat" | "always"

/**
 * Метка формы: эта машина принимает «запомнить». Клиент показывает флажки только с ней — иначе
 * старая машина отвергла бы ответ с незнакомым ключом.
 */
export const REMEMBERS = "buffLongChatRemember"

/**
 * Ответ на вопрос о длинном чате без «запомнить» — для проверки по полям формы — и сам выбор
 * «запомнить». Неверное значение «запомнить» — строка ошибки.
 */
export function remembered(answer: Readonly<Record<string, unknown>>): {
  readonly answer: Readonly<Record<string, unknown>>
  readonly remember?: Remember
  readonly invalid?: string
} {
  if (!(REMEMBER in answer)) return { answer }
  const { [REMEMBER]: value, ...rest } = answer
  if (value === "chat" || value === "always") return { answer: rest, remember: value }
  return { answer: rest, invalid: `Expected "chat" or "always" for: ${REMEMBER}` }
}

/** Вопрос перед продолжением длинного чата после паузы; его задаёт ядро — на языке человека (`t`). */
export function fields(t: BuffI18n.T = BuffI18n.english) {
  return [
    {
      key: FIELD,
      title: t("Long chat"),
      description: t(
        "This chat is long, and you haven't written in it for a while. Continuing will cost more than usual: the assistant will have to read the whole conversation again. You can first shorten the conversation to a brief summary — continuing will then be cheaper, but small details from the beginning may be lost.",
      ),
      type: "string" as const,
      options: [
        { value: COMPRESS, label: t("Shorten and continue") },
        { value: CONTINUE, label: t("Continue as is") },
      ],
      custom: false,
    },
  ] as const
}

/** Ответ на вопрос: сжать ли разговор перед продолжением. Любой другой ответ — продолжить как есть. */
export function compress(answer: Readonly<Record<string, unknown>>): boolean {
  return answer[FIELD] === COMPRESS
}

/** Ответ на вопрос как запоминаемое решение. */
export function answerOf(answer: Readonly<Record<string, unknown>>): Answer {
  return compress(answer) ? COMPRESS : CONTINUE
}

/** Предупреждение перед сменой режима, которую человек начал сам, посреди длинного чата. */
export function switchWarning(t: BuffI18n.T = BuffI18n.english) {
  return {
    title: t("Long chat"),
    text: t(
      "Switching the mode in the middle of a long conversation will cost a lot once: the assistant will have to read the whole conversation again. If you want to set something up, it is better to start a new chat.",
    ),
    newChat: t("Start a new chat"),
    switchAnyway: t("Switch anyway"),
    cancel: t("Cancel"),
  }
}

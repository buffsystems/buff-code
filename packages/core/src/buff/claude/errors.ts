// Buff (#1174): на что Claude Code жалуется — ошибками, которые Buff Code умеет показать.
//
// Claude Code сам повторяет запросы при перегрузке и временных сбоях, поэтому до Buff Code доходит
// уже окончательный отказ, и ход повторно сам не отправляется: повтор снова послал бы сообщение
// человека в сессию Claude Code. Вход истёк — просьбой войти заново; лимит плана — исчерпанной
// квотой, со сроком обнуления в словах самого Claude Code.
export * as ClaudeErrors from "./errors.js"

import {
  AIError,
  AuthenticationError,
  HttpContext,
  InvalidProviderOutputError,
  InvalidRequestError,
  ProviderInternalError,
  QuotaExceededError,
  TransportError,
} from "@opencode/ai"

export interface Failure {
  /** Слова Claude Code: текст итога хода или хвост stderr. */
  readonly text: string
  /** Категория отказа, если Claude Code её назвал (`authentication_failed`, `rate_limit`, …). */
  readonly category?: string
  /** Код ответа API. */
  readonly status?: number
  /** Чем кончился ход (`error_max_turns`, …). */
  readonly subtype?: string
}

const AUTH = /\/login|not logged in|login expired|login reached its time limit|invalid api key|authentication/i
const LIMIT = /hit your .*limit|usage limit|limit reached|out of extra usage/i
const BILLING = /credit balance is too low|monthly spend limit|billing/i

export type Kind = "auth" | "limit" | "billing" | "overloaded" | "stopped" | "other"

export function kind(failure: Failure): Kind {
  const category = failure.category ?? ""
  if (["authentication_failed", "oauth_org_not_allowed", "account_on_hold"].includes(category)) return "auth"
  if (failure.status === 401 || failure.status === 403 || AUTH.test(failure.text)) return "auth"
  if (category === "billing_error" || BILLING.test(failure.text)) return "billing"
  if (category === "rate_limit" || failure.status === 429 || LIMIT.test(failure.text)) return "limit"
  if (category === "overloaded" || category === "server_error" || (failure.status ?? 0) >= 500) return "overloaded"
  if (failure.subtype === "error_max_turns" || failure.subtype === "error_max_budget_usd") return "stopped"
  return "other"
}

/** Ответ API, который повторять не нужно: Claude Code уже повторял сам. */
const final = (status: number) =>
  new HttpContext({ url: "claude://local", status, headers: { "x-should-retry": "false" } })

export function from(failure: Failure): AIError {
  const message = failure.text.trim() || "Claude Code did not answer"
  switch (kind(failure)) {
    case "auth":
      return new AIError({ reason: new AuthenticationError({ message }) })
    case "limit":
    case "billing":
      return new AIError({ reason: new QuotaExceededError({ message }) })
    case "overloaded":
      return new AIError({ reason: new ProviderInternalError({ message, http: final(failure.status ?? 529) }) })
    case "stopped":
      return new AIError({ reason: new InvalidProviderOutputError({ message }) })
    case "other":
      return new AIError({ reason: new InvalidRequestError({ message }) })
  }
}

/** `claude` вышел посреди хода или не запустился. */
export const exited = (code: number | null, stderr: string) => {
  const text = stderr.trim()
  if (text && kind({ text }) === "auth") return from({ text })
  return new AIError({
    reason: new TransportError({
      message: text || `Claude Code stopped unexpectedly${code === null ? "" : ` (exit code ${code})`}`,
      transport: "http",
      operation: "read",
      delivery: "rejected",
    }),
  })
}

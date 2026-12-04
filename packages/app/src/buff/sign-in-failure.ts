import type { FormAnswer } from "@opencode/client/promise"
import { attemptGone } from "@opencode/schema/buff-failure"
import { BuffFirstRun } from "@opencode/schema/buff-first-run"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { formatServerError } from "@/runtime/server/errors"

/**
 * Отказ входа в окне подключения (#458). У апстрима причина терялась («Authorization failed:
 * [object Object]»), окно оставалось без действий, а введённый адрес пропадал. Здесь решается,
 * что показать: причину — словами сервера; если вход спрашивал адрес — снова форму с этим
 * адресом, чтобы поправить его и повторить.
 */
export type SignInFailure =
  | { readonly back: "form"; readonly message: string; readonly answer: FormAnswer }
  | { readonly back: "error"; readonly message: string }

export function signInFailure(
  error: unknown,
  answer: FormAnswer | undefined,
  t: BuffI18n.T = BuffI18n.english,
): SignInFailure {
  const message = attemptGone(error)
    ? t(BuffFirstRun.LINK_EXPIRED)
    : formatServerError(error, undefined, t("Could not sign in. Try again."))
  return answer ? { back: "form", message, answer } : { back: "error", message }
}

/**
 * A pasted code the service refused (#1087). The client rejects with a plain object, which read as
 * «[object Object]» under the field. A gone attempt (expired link) is `expired`: the dialog shows its
 * failure with «Retry», which asks for a fresh link; any other refusal stays under the field.
 */
export function codeFailure(
  error: unknown,
  t: BuffI18n.T,
  fallback: string,
): { readonly expired: boolean; readonly message: string } {
  if (attemptGone(error)) return { expired: true, message: t(BuffFirstRun.LINK_EXPIRED) }
  return { expired: false, message: formatServerError(error, undefined, fallback) }
}

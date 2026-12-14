export * as InstructionApproval from "./approval.js"

/**
 * Buff (#1137): разрешение проекту читать внешние файлы — те, что его файлы инструкций
 * подключают (`@путь`) из-за пределов проекта. Такой файл в общий проект мог вписать кто угодно,
 * поэтому решает человек, один раз на проект: разрешить или отказать. Пока решения нет, файлы не
 * читаются и модель их не видит; после отказа — тоже, и вопрос больше не задаётся.
 */
export type Decision = "approved" | "declined"
export type Decisions = { readonly [project: string]: Decision }

/** Ключ хранилища пользователя: решения по проектам. */
export const KEY = "instruction-imports"

export function decode(stored: unknown): Decisions {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {}
  return Object.fromEntries(
    Object.entries(stored).filter(
      (entry): entry is [string, Decision] => entry[1] === "approved" || entry[1] === "declined",
    ),
  )
}

export type State = "none" | "pending" | Decision

/** `none` — внешних файлов нет; `pending` — есть и ждут решения. */
export function state(decision: Decision | undefined, external: readonly string[]): State {
  if (external.length === 0) return "none"
  return decision ?? "pending"
}

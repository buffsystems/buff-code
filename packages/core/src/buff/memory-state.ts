export * as BuffMemoryState from "./memory-state.js"

/**
 * Состояния памяти, которую ведёт агент (#1137), — все в одном месте.
 *
 * ВЫКЛЮЧЕНА (для всех чатов этого запуска): модель не получает ни правил памяти, ни оглавления,
 * инструментов памяти у неё нет. Выключают, по старшинству:
 *   1. запуск без настроек пользователя и проекта (`discovery: false` у экземпляра) — память не
 *      читается вовсе, и ничто ниже её не включит; запуск без настроек проекта оставляет память
 *      аккаунта, без настроек пользователя — память проекта;
 *   2. переменная окружения `BUFF_MEMORY_OFF`: `1` (или `true`) выключает; `0` (или `false`)
 *      включает и главнее выключателя в настройках;
 *   3. общий выключатель памяти в настройках (список выключенного, запись `*`); он же выключает
 *      файлы инструкций, а переменная окружения — только память.
 * Одну память (аккаунта или проекта) выключает её запись в том же списке; память аккаунта в одном
 * проекте — запись `project:<id>:account`.
 *
 * ПРИОСТАНОВЛЕНА (в одном чате): человек остановил память в этом чате. Инструменты памяти
 * отвечают отказом, ничего не читается и не пишется, а модели сказано не пользоваться и тем, что
 * уже загружено. Чат, порождённый приостановленным (помощник, фоновая работа), приостановлен
 * тоже и сам себя включить не может. Просьба «не используй память» в сообщении — не это
 * состояние: её исполняет сама модель по правилам памяти.
 *
 * ТОЛЬКО ЧТЕНИЕ: в каталог памяти нельзя писать (нет прав, файловая система только для чтения).
 * Память читается как обычно, а инструменты, которые пишут, отвечают, что запись невозможна.
 * Общей памяти команды нет, поэтому другого источника этого состояния нет.
 */
export const ENV = "BUFF_MEMORY_OFF"

export type Reason = "bare" | "env" | "settings"

export interface Input {
  /** Значение `BUFF_MEMORY_OFF`. */
  readonly env: string | undefined
  /** Общий выключатель памяти в настройках. */
  readonly switchedOff: boolean
  /** Читаются ли настройки пользователя и проекта (запуск без них — нет). */
  readonly global: boolean
  readonly project: boolean
}

export interface Global {
  /** Память аккаунта и память проекта: читаются ли. */
  readonly account: boolean
  readonly project: boolean
  /** Память выключена целиком — и почему. */
  readonly off?: Reason
  /** Переменная окружения включила память поверх выключателя в настройках. */
  readonly forcedOn?: true
}

const flag = (value: string | undefined) => {
  const text = value?.trim().toLowerCase()
  if (text === "1" || text === "true") return true
  if (text === "0" || text === "false") return false
  return undefined
}

export function resolve(input: Input): Global {
  const none = { account: false, project: false }
  if (!input.global && !input.project) return { ...none, off: "bare" }
  const env = flag(input.env)
  if (env === true) return { ...none, off: "env" }
  if (env === undefined && input.switchedOff) return { ...none, off: "settings" }
  return {
    account: input.global,
    project: input.project,
    ...(env === false && input.switchedOff ? { forcedOn: true as const } : {}),
  }
}

/** Ошибка записи, которая значит «в память сейчас нельзя писать», а не сбой. */
export const readOnly = (cause: unknown) =>
  ["EACCES", "EPERM", "EROFS"].includes(String((cause as { code?: unknown } | undefined)?.code))

/**
 * Приостановлен ли чат: он сам или любой чат, который его породил. `parent` — кто породил чат;
 * цепочка конечна, но от петли в данных защищаемся.
 */
export function paused(
  sessionID: string,
  isPaused: (sessionID: string) => boolean,
  parent: (sessionID: string) => string | undefined,
): { readonly paused: boolean; readonly inherited: boolean } {
  const seen = new Set<string>()
  for (let at: string | undefined = sessionID; at !== undefined && !seen.has(at); at = parent(at)) {
    seen.add(at)
    if (isPaused(at)) return { paused: true, inherited: at !== sessionID }
  }
  return { paused: false, inherited: false }
}

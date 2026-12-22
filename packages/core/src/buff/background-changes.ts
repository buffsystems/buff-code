export * as BackgroundChanges from "./background-changes.js"

import type { Job } from "../job.js"

/**
 * Фоновая работа чата началась или кончилась (#1226) — и посреди хода тоже, когда событий хода
 * нет. Задания называют здесь чат, а плагин `buff.background` говорит о нём клиентам.
 */

const listeners = new Set<(sessionID: string) => void>()

export function subscribe(listener: (sessionID: string) => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Чат, которому принадлежит фоновая работа: команда — своему, агент — тому, кто его запустил. */
export const chatOf = (recovery: Job.Recovery): string =>
  recovery.kind === "shell" ? recovery.sessionID : recovery.parentSessionID

export function tell(recovery: Job.Recovery) {
  const session = chatOf(recovery)
  // Запись о работе уже сделана, а само задание сменит состояние сразу после неё.
  if (listeners.size) setTimeout(() => listeners.forEach((listener) => listener(session)), 0)
}

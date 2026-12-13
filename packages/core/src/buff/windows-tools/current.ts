export * as WindowsToolsCurrent from "./current.js"

import path from "path"
import { WindowsToolsPlan } from "./plan.js"

/**
 * Что набор для Windows (#1135) даёт командам прямо сейчас. Пишет служба набора — после обзора
 * машины и каждой установки; читают выбор оболочки и запуск команд — синхронно, без похода на
 * диск. Пока служба ничего не записала (не Windows, набор не вшит, служба не стартовала), всё
 * как раньше.
 */

export type Snapshot = {
  readonly found: WindowsToolsPlan.Found
  readonly installed: WindowsToolsPlan.Installed
  /** Каталог с `python3` для Python человека, у которого `python3` — заглушка магазина. */
  readonly shims?: string
}

let snapshot: Snapshot | undefined
const listeners = new Set<() => void>()

export function get() {
  return snapshot
}

export function set(next: Snapshot | undefined) {
  snapshot = next
  for (const listener of listeners) listener()
}

/** Изменения — выбору оболочки, чтобы сбросить запомненную. */
export function watch(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** bash для команд модели: Git Bash человека или наш; нет — undefined. */
export function bash() {
  return snapshot && WindowsToolsPlan.bash(snapshot.found, snapshot.installed)
}

/** Наш bash, если он готов, — для списка оболочек в настройках. */
export function ours() {
  return snapshot?.installed.git && path.join(snapshot.installed.git, WindowsToolsPlan.EXECUTABLES.git.bash)
}

/** Окружение запускаемой команды: наши каталоги в PATH, Python в UTF-8. Систему не трогает — только эту команду. */
export function env<T extends Readonly<Record<string, string | undefined>>>(input: T): T {
  if (!snapshot) return input
  const withPath = WindowsToolsPlan.withPath(
    input,
    WindowsToolsPlan.pathEntries(snapshot.found, snapshot.installed, snapshot.shims),
  )
  return WindowsToolsPlan.withUtf8Python(withPath, snapshot.found, snapshot.installed) as T
}

export * as OfficeRun from "./run.js"

import { inspect } from "node:util"

/**
 * Выполнить код модели с уже загруженными библиотеками: код — тело асинхронной функции, библиотеки
 * приходят в него именованными параметрами. Так модель пишет тот же скрипт, что и с установленными
 * пакетами, но ставить ничего не нужно. Вывод `console.*` и возвращённое значение — ответ; на время
 * кода сюда же идёт и глобальный `console` (им пишут предупреждения библиотеки), а не в поток MCP.
 */
export async function run(code: string, libraries: Record<string, unknown>): Promise<string> {
  const lines: string[] = []
  const print = (...values: unknown[]) =>
    void lines.push(values.map((value) => (typeof value === "string" ? value : inspect(value, { depth: 6 }))).join(" "))
  const console = { log: print, info: print, warn: print, error: print, debug: print }
  const names = [...Object.keys(libraries), "console"]
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
    ...args: string[]
  ) => (...values: unknown[]) => Promise<unknown>
  const body = new AsyncFunction(...names, code)
  const global = globalThis.console
  const saved = { log: global.log, info: global.info, warn: global.warn, error: global.error, debug: global.debug }
  Object.assign(global, console)
  try {
    const value = await body(...Object.values(libraries), console)
    if (value !== undefined) lines.push(typeof value === "string" ? value : inspect(value, { depth: 6 }))
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : `Error: ${String(error)}`
    throw new Error([...lines, message].join("\n"))
  } finally {
    Object.assign(global, saved)
  }
  return lines.join("\n") || "(done, no output)"
}

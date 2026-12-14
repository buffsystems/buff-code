// Настройки → Экспериментальные → «Только режим кода для встроенных инструментов» (#1142): ключ
// `experimental.code_mode_only` глобального конфига сервера; пишется через config.update.

import type { ConfigEntry } from "@opencode/client/promise"

/** Whether the global documents switch the built-in tools to Code Mode only; the last one wins. */
export function codeModeOnly(entries: readonly ConfigEntry[]): boolean {
  // Only the global documents count: the first directory entry starts the project's own config.
  const boundary = entries.findIndex((entry) => entry.type === "directory")
  const global = boundary === -1 ? entries : entries.slice(0, boundary)
  const documents = global.flatMap((entry) => (entry.type === "document" ? [entry.info] : []))
  return documents.findLast((info) => info.experimental?.code_mode_only !== undefined)?.experimental?.code_mode_only === true
}

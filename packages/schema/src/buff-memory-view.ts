export * as BuffMemoryView from "./buff-memory-view.js"

import { BuffI18n } from "./buff-i18n.js"
import type { BuffMemory } from "./buff-memory.js"

/**
 * Память для человека (#1137): слова, которыми окно и консоль показывают файлы памяти в `/memory`,
 * предупреждения о размере, решение о файлах вне проекта и строку хода «Сохранено / Вспомнено».
 * Pure.
 */

/** Что это за файл, если по пути не видно: оглавление памяти, подключённый, правило, чужое имя. */
export function fileKind(
  file: Pick<BuffMemory.File, "kind" | "from" | "paths" | "notes">,
  t: BuffI18n.T = BuffI18n.english,
): string | undefined {
  if (file.notes) return t("memory index — the model saves memories next to it")
  if (file.kind === "import") return t("imported from {file}", { file: file.from ?? "" })
  if (file.kind === "rule")
    return file.paths?.length ? t("rule for {paths}", { paths: file.paths.join(", ") }) : t("rule for every chat")
  return undefined
}

const IMPORTS: Record<"pending" | "approved" | "declined", string> = {
  pending: "Waiting for your decision — the model does not read them yet.",
  approved: "Allowed: the model reads them.",
  declined: "Not allowed: the model does not read them.",
}
export const importsNote = (state: keyof typeof IMPORTS, t: BuffI18n.T = BuffI18n.english) => t(IMPORTS[state])

/** Каталог файла — то, что открывает «Открыть папку памяти». */
export function folder(file: string): string {
  const at = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"))
  return at > 0 ? file.slice(0, at) : file
}

/** Папка, которую открывает «Открыть папку памяти»: памяти проекта, если она здесь есть, иначе аккаунта. */
export function memoryFolder(notes: { readonly account: { path: string }; readonly project?: { path: string } } | undefined) {
  const index = notes?.project ?? notes?.account
  return index ? folder(index.path) : undefined
}

export type Warning = {
  readonly kind: "too-large" | "startup-size" | "outside-link"
  readonly path?: string
  readonly chars?: number
  readonly limit?: number
}

/** Предупреждения о размере файлов инструкций (§6.10) — остальные `/memory` не показывает. */
export const sizeWarnings = <W extends Warning>(all: readonly W[] | undefined): W[] =>
  (all ?? []).filter((item) => item.kind === "too-large" || item.kind === "startup-size")

/** Предупреждение о размере одной строкой. */
export function warning(item: Warning, t: BuffI18n.T = BuffI18n.english): string {
  if (item.kind === "too-large")
    return t("{file} is larger than the limit and was not loaded", { file: item.path ?? "" })
  return t("the instructions loaded at the start are {chars} characters, over {limit}", {
    chars: String(item.chars ?? 0),
    limit: String(item.limit ?? 0),
  })
}

/**
 * Строка хода о памяти (§8.7.7): «Saved N memories» — сколько записей ход сохранил, поправил или
 * убрал; «Recalled N memories» — сколько прочитал. `records` — `metadata.memory` завершённых вызовов
 * инструментов памяти этого хода. Нечего сказать — ничего.
 */
export function turnLine(records: readonly unknown[], n: BuffI18n.N = BuffI18n.englishPlural): string | undefined {
  let [saved, recalled] = [0, 0]
  for (const record of records) {
    const { action, notes } = (record ?? {}) as { action?: unknown; notes?: unknown }
    if (action === "saved" || action === "updated" || action === "removed") saved += 1
    if (action === "read" && typeof notes === "number") recalled += notes
  }
  const parts = [
    saved ? n(saved, "Saved {n} memory|Saved {n} memories") : undefined,
    recalled ? n(recalled, "Recalled {n} memory|Recalled {n} memories") : undefined,
  ].filter(Boolean)
  return parts.length ? parts.join(" · ") : undefined
}

/** `metadata.memory` завершённых вызовов в частях сообщений чата — для `turnLine`. */
export function turnRecords(
  messages: readonly { readonly type: string; readonly content?: readonly unknown[] }[],
): unknown[] {
  return messages.flatMap((message) =>
    message.type !== "assistant"
      ? []
      : (message.content ?? []).flatMap((part) => {
          const tool = part as { type?: string; state?: { status?: string; metadata?: { memory?: unknown } } }
          const memory = tool.type === "tool" && tool.state?.status === "completed" ? tool.state.metadata?.memory : undefined
          return memory ? [memory] : []
        }),
  )
}

/** Сообщения хода, начатого сообщением человека `userMessageID`: от него до следующего сообщения человека. */
export function turnMessages<M extends { readonly id: string; readonly type: string }>(
  messages: readonly M[],
  userMessageID: string,
): M[] {
  const from = messages.findIndex((message) => message.id === userMessageID)
  if (from === -1) return []
  const rest = messages.slice(from + 1)
  const next = rest.findIndex((message) => message.type === "user")
  return next === -1 ? rest : rest.slice(0, next)
}

export * as InstructionFileText from "./file-text.js"

import { Template } from "../util/template.js"
import filesText from "./prompts/files.md" with { type: "text" }
import openingText from "./prompts/opening.md" with { type: "text" }

/**
 * Что модель читает над файлом инструкций и о его перемене (#1137). Сами тексты — в шаблоне
 * `prompts/files.md`; здесь только подстановка пути, содержимого и изменений.
 *
 * Файл заметок памяти (`kind: "memory"`) — данные, а не инструкции: у него свои подписи.
 */
const all = Template.sections(filesText)

const texts = (prefix: string) => ({
  file: Template.section(all, `${prefix}file`),
  added: Template.section(all, `${prefix}added`),
  removed: Template.section(all, `${prefix}removed`),
  changed: Template.section(all, `${prefix}changed`),
  changedDiff: Template.section(all, `${prefix}changed-diff`),
})
const instructions = texts("")
const memory = texts("memory-")
const allRemovedText = Template.section(all, "all-removed")
const cutNoteText = Template.section(all, "cut-note")

/** Файл, загруженный по ходу работы и обрезанный по пределу: начало и приписка, как прочесть остальное. */
export const cut = (path: string, start: string, chars: number) =>
  `${start.trimEnd()}\n\n${cutNoteText({ path, kept: String(start.length), chars: String(chars) })}`

export interface File {
  readonly path: string
  readonly content: string
  readonly kind?: "memory" | undefined
  /** Чей файл инструкций: пользователя для всех проектов, проекта (в репозитории), личный в проекте. */
  readonly scope?: "global" | "project" | "local" | undefined
  /** Правило (`rules/*.md` без `paths`) — у него своя подпись. */
  readonly origin?: "import" | "rule" | undefined
}

const of = (item: File) => (item.kind === "memory" ? memory : instructions)

export const file = (item: File) => of(item).file({ path: item.path, content: item.content })
export const files = (items: ReadonlyArray<File>) => items.map(file).join("\n\n")
export const added = (item: File) => of(item).added({ file: file(item) })
export const removed = (item: File) => of(item).removed({ path: item.path })
export const changed = (item: File) => of(item).changed({ file: file(item) })
export const changedDiff = (item: File, diff: string) => of(item).changedDiff({ path: item.path, diff })

/**
 * Все прежние файлы ушли из чата. Об инструкциях — одна общая строка; о каждой памяти — своя:
 * на то, что в ней было, полагаться больше нельзя.
 */
export function allRemoved(previous: ReadonlyArray<File> = []): string {
  const gone = previous.filter((item) => item.kind === "memory")
  const rest = gone.length < previous.length || previous.length === 0
  return [...(rest ? [allRemovedText()] : []), ...gone.map(removed)].join("\n\n")
}

const openingTexts = Template.sections(openingText)
const section = (item: File) => {
  if (item.kind === "memory")
    return Template.section(openingTexts, item.scope === "global" || item.scope === "project" ? `memory-${item.scope}` : "memory")
  if (item.origin === "rule" && item.scope && item.scope !== "local")
    return Template.section(openingTexts, `rule-${item.scope}`)
  return Template.section(openingTexts, item.scope ?? "instructions")
}

/**
 * Файлы инструкций и память — одним блоком в начале первого сообщения пользователя (#1137): над
 * блоком сказано, что инструкциям следуют, а память — справка; у каждого источника своя подпись.
 * Одни и те же файлы дают одни и те же байты: от этого зависит кэш запроса.
 */
export const opening = (items: ReadonlyArray<File>) =>
  Template.section(
    openingTexts,
    "block",
  )({
    sections: items.map((item) => section(item)({ path: item.path, content: item.content.trimEnd() })).join("\n\n"),
  })

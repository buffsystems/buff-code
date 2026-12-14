export * as BuffMemoryPassRoles from "./memory-pass-roles.js"

import type { Permission } from "@opencode/schema/permission"
import { Template } from "../util/template.js"
import consolidationText from "./prompts/memory-consolidation.md" with { type: "text" }
import gateText from "./prompts/memory-extraction-gate.md" with { type: "text" }
import indexText from "./prompts/memory-pass-index.md" with { type: "text" }
import extractionText from "./prompts/memory-extraction.md" with { type: "text" }
import statesText from "./prompts/memory-states.md" with { type: "text" }

/**
 * Роли фоновых проходов памяти (#1137): вопрос «есть ли что сохранять», извлечение и уборка. У
 * каждой — свой шаблон с полным текстом роли (`prompts/memory-extraction-gate.md`,
 * `prompts/memory-extraction.md`, `prompts/memory-consolidation.md`); здесь только подстановка и права.
 */
export const AGENTS = {
  gate: "memory-extraction-gate",
  extraction: "memory-extraction",
  consolidation: "memory-consolidation",
} as const
export type Role = keyof typeof AGENTS
/** Проходы, которые пишут в память. */
export type Kind = Exclude<Role, "gate">

export const isRole = (agent: string) => (Object.values(AGENTS) as string[]).includes(agent)

/** Пометка чата прохода: по ней его узнают движок и клиенты. */
export const MARK = "buff.memory.pass"

const DENY_ALL: Permission.Ruleset[number] = { action: "*", resource: "*", effect: "deny" }
/**
 * Права прохода: память и чтение файлов проекта — больше ничего. Ни оболочки, ни правок, ни сети,
 * ни подключений (их инструменты закрывает первое правило), ни вопросов человеку, ни субагентов,
 * ни каталогов вне проекта. Эти правила кладутся и агенту, и чату прохода: правила чата идут
 * после правил агента, так что разрешение из чужой настройки их не отменяет.
 */
export const RULES: Permission.Ruleset = [
  DENY_ALL,
  { action: "memory_read", resource: "*", effect: "allow" },
  { action: "memory_save", resource: "*", effect: "allow" },
  { action: "memory_update", resource: "*", effect: "allow" },
  { action: "memory_forget", resource: "*", effect: "allow" },
  { action: "read", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "deny" },
  { action: "read", resource: "*.env.*", effect: "deny" },
  { action: "glob", resource: "*", effect: "allow" },
  { action: "grep", resource: "*", effect: "allow" },
]
/** Права вопроса перед проходом: инструментов у него нет вовсе. */
export const GATE_RULES: Permission.Ruleset = [DENY_ALL]
export const rulesOf = (role: Role) => (role === "gate" ? GATE_RULES : RULES)

const texts = {
  gate: Template.sections(gateText),
  extraction: Template.sections(extractionText),
  consolidation: Template.sections(consolidationText),
}
const states = Template.sections(statesText)
const listing = Template.sections(indexText)

/**
 * Что сейчас в памяти — для проходов: каждая память со своим заголовком, записи с номерами. Имя
 * может повторяться в проекте и в аккаунте — номер нет, поэтому проходы называют запись номером.
 */
export const index = (
  places: readonly {
    readonly scope: "project" | "account"
    readonly entries: readonly {
      readonly id: string
      readonly name: string
      readonly type: string
      readonly description: string
    }[]
  }[],
) =>
  places.every((place) => place.entries.length === 0)
    ? ""
    : places
        .map((place) =>
          Template.section(
            listing,
            `scope-${place.scope}`,
          )({
            lines: place.entries.length
              ? place.entries
                  .map((entry) =>
                    Template.section(
                      listing,
                      "line",
                    )({ id: entry.id, name: entry.name, type: entry.type, text: entry.description }),
                  )
                  .join("\n")
              : Template.section(listing, "none")(),
          }).trim(),
        )
        .join("\n\n")

/** Системная инструкция роли. */
export const role = (name: Role) => Template.section(texts[name], "role")().trim()

/** Реплика чата в отрезке для прохода. */
export const said = (who: "user" | "assistant", text: string) =>
  Template.section(texts.extraction, `said-${who}`)({ text })

/** Часть отрезка: просмотренное раньше (только контекст) или новое с прошлого просмотра. */
export const part = (which: "reviewed" | "new", messages: string) =>
  Template.section(texts.extraction, `excerpt-${which}`)({ messages })

/** Вопрос перед проходом извлечения: оглавление памяти и отрезок чата. */
export const gateTask = (input: { readonly index: string; readonly excerpt: string }) =>
  Template.section(
    texts.gate,
    "task",
  )({ index: input.index.trim() || emptyIndex(), excerpt: input.excerpt }).trim()

/**
 * Ответ на вопрос: ждать ли записи и не отказался ли человек от памяти в этом чате. Ответ не
 * разобрать — проход идёт: лучше лишний, чем упущенное. Отказ главнее «да».
 */
export function gateAnswer(answer: string) {
  const found = /\{[^{}]*"write_likely"\s*:\s*(true|false)[^{}]*\}/.exec(answer)
  const optedOut = found !== null && /"opted_out"\s*:\s*true/.test(found[0])
  return { writeLikely: found ? found[1] === "true" && !optedOut : true, optedOut }
}

/** Проход закончил строкой «Opted out.»: человек просил не пользоваться памятью в этом чате. */
export const passOptedOut = (text: string) => /^opted out\.?$/i.test(text.trim().split("\n").at(-1)?.trim() ?? "")

const emptyIndex = () => Template.section(texts.gate, "index-empty")()

/** Задание проходу извлечения: что уже в памяти, отрезок чата с прошлого раза и сколько шагов на всё. */
export const extractionTask = (input: {
  readonly date: string
  readonly directory: string
  readonly index: string
  readonly excerpt: string
  readonly steps: number
}) =>
  Template.section(
    texts.extraction,
    "task",
  )({ ...input, index: input.index.trim() || emptyIndex(), steps: String(input.steps) }).trim()

/** Задание проходу уборки: что в памяти и в пределе ли оглавления. */
export const consolidationTask = (input: {
  readonly date: string
  readonly directory: string
  readonly index: string
  readonly over: boolean
}) =>
  Template.section(
    texts.consolidation,
    "task",
  )({
    date: input.date,
    directory: input.directory,
    index: input.index,
    index_state: Template.section(texts.consolidation, input.over ? "index-over" : "index-within")(),
  }).trim()

/** Отказ вызову, которому нужно подтверждение человека: в фоновом проходе ответить некому. */
export const denied = () => Template.section(states, "background-denied")()

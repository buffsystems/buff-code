export * as BuffMemoryText from "./memory-text.js"

import { Template } from "../util/template.js"
import type { BuffMemoryLimits } from "./memory-limits.js"
import forgetText from "./prompts/memory-forget.md" with { type: "text" }
import inputsText from "./prompts/memory-inputs.md" with { type: "text" }
import limitsText from "./prompts/memory-limits.md" with { type: "text" }
import notesText from "./prompts/memory-notes.md" with { type: "text" }
import readText from "./prompts/memory-read.md" with { type: "text" }
import repliesText from "./prompts/memory-replies.md" with { type: "text" }
import rulesText from "./prompts/memory-rules.md" with { type: "text" }
import saveText from "./prompts/memory-save.md" with { type: "text" }
import statesText from "./prompts/memory-states.md" with { type: "text" }
import updateText from "./prompts/memory-update.md" with { type: "text" }

/**
 * Тексты памяти для модели (#1137): правила памяти, описания инструментов и их полей, ответы
 * инструментов, строка над оглавлением. Сами тексты — в шаблонах `prompts/memory-*.md`; здесь
 * только подстановка.
 */
const replies = Template.sections(repliesText)
const inputs = Template.sections(inputsText)
const reply = (name: string) => Template.section(replies, name)

export const description = {
  save: saveText.trim(),
  update: updateText.trim(),
  forget: forgetText.trim(),
  read: readText.trim(),
}

/** Раздел системных инструкций о памяти: что это, что сохранять, менять, убирать и как пользоваться. */
export const rules = rulesText.trim()

/** Описания полей ввода — по имени раздела шаблона `memory-inputs.md`. */
export const input = (name: string) => Template.section(inputs, name)()

const limitTexts = Template.sections(limitsText)
const limit = (name: string) => (params: { readonly [key: string]: string | number }) =>
  Template.section(
    limitTexts,
    name,
  )(Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])))
// Какой предел сработал и его величина — для шаблонов об оглавлении за пределом.
const exceeded = (review: BuffMemoryLimits.Review, limits: BuffMemoryLimits.Limits) => {
  const { fitted } = review
  const byLines = fitted.over === "lines"
  return {
    kind: byLines ? "lines" : "size",
    params: {
      lines: fitted.lines,
      kept: fitted.kept,
      cut: fitted.lines - fitted.kept,
      bytes: fitted.bytes,
      limit: byLines ? limits.indexMaxLines : Math.min(limits.indexMaxBytes, limits.indexMaxChars ?? Infinity),
      target: limits.indexTargetLines,
    },
  }
}

/**
 * Оглавление памяти, как его получает модель: строка о том, что это, и указатели — сколько их
 * помещается в пределы чата. Обрезано — ниже сказано, сколько, и как прочесть остальное.
 */
/** Строки оглавления, что идут модели: в пределе — как есть, за пределом — с припиской, что обрезано. */
export const fitted = (review: BuffMemoryLimits.Review, limits: BuffMemoryLimits.Limits) => {
  if (review.state !== "over") return review.fitted.text
  const { kind, params } = exceeded(review, limits)
  return `${review.fitted.text}\n${limit(`cut-${kind}`)(params)}\n`
}

export const notes = (review: BuffMemoryLimits.Review, limits: BuffMemoryLimits.Limits) => {
  const text = Template.fill(notesText.replace(/\n$/, ""), { notes: review.fitted.text })
  if (review.state !== "over") return text
  const { kind, params } = exceeded(review, limits)
  return `${text}\n${limit(`cut-${kind}`)(params)}\n`
}

/**
 * Что сказать модели после записи, когда оглавление вышло за предел, близко к нему или в нём
 * слишком длинные строки. Всё в порядке — пусто.
 */
export const advice = (scope: string, review: BuffMemoryLimits.Review, limits: BuffMemoryLimits.Limits) => {
  const over = () => {
    const { kind, params } = exceeded(review, limits)
    return limit(`over-${kind}`)({ scope, ...params })
  }
  const near = () =>
    limit("near")({
      scope,
      lines: review.fitted.lines,
      bytes: review.fitted.bytes,
      maxLines: limits.indexMaxLines,
      maxBytes: limits.indexMaxBytes,
      target: limits.indexTargetLines,
    })
  const long = () =>
    limit("long")({ scope, count: review.long, warn: limits.indexLineWarnChars, soft: limits.indexLineSoftChars })
  return [
    ...(review.state === "over" ? [over()] : review.state === "near" ? [near()] : []),
    ...(review.long ? [long()] : []),
  ].join("\n\n")
}

interface Entry {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly description: string
  readonly body: string
  readonly saved?: string
  readonly modified?: string
}
type Record = { readonly scope: string; readonly id: string; readonly name: string; readonly text: string }

/** Описание как законченное предложение: без точки в конце — с точкой, со своим знаком — как есть. */
export const closed = (text: string) => (/[.!?…]["'»”)]*$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)
const sentence = <R extends Record>(record: R) => ({ ...record, text: closed(record.text) })

const day = (iso: string | undefined) => iso?.slice(0, 10)
// Запись с номером, именем и типом; день сохранения — когда он известен.
const numbered = (entry: Entry) => {
  const params = { id: entry.id, name: entry.name, type: entry.type, text: entry.description }
  const date = day(entry.saved)
  return date ? reply("note-dated")({ ...params, date }) : reply("note")(params)
}
const lines = (all: readonly Entry[]) => all.map(numbered).join("\n")

export const saved = (record: Record, similar: readonly Entry[] = []) =>
  similar.length
    ? reply("saved-similar")({ ...sentence(record), notes: lines(similar) })
    : reply("saved")(sentence(record))
export const known = (record: Record) => reply("known")(sentence(record))
export const updated = (record: Record & { readonly previous: string; readonly previousName?: string }) =>
  reply(record.previousName ? "updated-renamed" : "updated")({
    ...sentence(record),
    previous: closed(record.previous),
    ...(record.previousName ? { previousName: record.previousName } : {}),
  })
export const removed = (record: Record) => reply("removed")(sentence(record))
export const missing = (id: string) => reply("missing")({ id: id.trim() })
export const empty = () => reply("empty")()

/** Записи каждой памяти с номерами — ответ `memory_read` без имени. */
export const listed = (places: readonly { scope: string; path: string; entries: readonly Entry[] }[]) =>
  places
    .map((place) =>
      reply("read-place")({
        scope: place.scope,
        path: place.path,
        notes: place.entries.length ? lines(place.entries) : reply("read-empty")(),
      }),
    )
    .join("\n\n")

/** Одна запись целиком — ответ `memory_read` с номером или именем. */
export const read = (found: { scope: string; path: string; entry: Entry }) =>
  reply("read-one")({
    scope: found.scope,
    path: found.path,
    id: found.entry.id,
    name: found.entry.name,
    type: found.entry.type,
    text: found.entry.description,
    saved: day(found.entry.saved) ?? reply("unknown-date")(),
    modified: day(found.entry.modified) ?? reply("unknown-date")(),
    body: found.entry.body || reply("read-one-no-body")(),
  })

const states = Template.sections(statesText)
/** Память приостановлена в чате (#1137): ответ инструмента, раздел системных инструкций, сообщения о перемене. */
export const paused = {
  tool: Template.section(states, "paused-tool")(),
  note: Template.section(states, "paused-note")(),
  now: Template.section(states, "paused-now")(),
  resumed: Template.section(states, "resumed-now")(),
}
/** В память сейчас нельзя писать: ответ инструмента, который пишет. */
export const readOnly = (scope: string, path: string) => Template.section(states, "read-only")({ scope, path })

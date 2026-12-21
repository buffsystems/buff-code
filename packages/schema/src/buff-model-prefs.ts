export * as BuffModelPrefs from "./buff-model-prefs.js"

import { Schema } from "effect"
import { define } from "./rpc.js"

/**
 * Какие модели предлагают списки выбора (#743, #1143): каждая модель из списка провайдера включена;
 * выключена только та, которую человек выключил в «Управлении моделями», и эта отметка остаётся.
 * Модель, выбранная в чате, остаётся в списке и выключенной. Отметки ставят в окне и в консоли
 * (#1203); служба машины сводит их и хранит, чтобы окно, консоль, редактор команд и субагентов и
 * телефон (`models.list`) предлагали один набор.
 */

export const Visibility = Schema.Literals(["show", "hide"])
export type Visibility = typeof Visibility.Type

export const Choice = Schema.Struct({
  providerID: Schema.String,
  modelID: Schema.String,
  visibility: Visibility,
  /** Когда выбрано, мс (#1203): из окна и консоли в силе более поздний выбор; у прежних отметок времени нет. */
  at: Schema.optional(Schema.Number),
})
export type Choice = typeof Choice.Type

/** Отметки человека; присланное служба сводит с тем, что хранит (`merge`), — слать можно и одну. */
export const Prefs = Schema.Struct({ user: Schema.Array(Choice) })
export type Prefs = typeof Prefs.Type

const portable = Schema.toStandardSchemaV1

export const Rpc = define({
  id: "buff.model-prefs",
  methods: {
    prefs: { input: portable(Schema.Struct({})), output: portable(Prefs) },
    setPrefs: { input: portable(Prefs), output: portable(Schema.Undefined) },
  },
  events: { changed: { schema: portable(Schema.Struct({})) } },
})

export interface Candidate {
  readonly providerID: string
  readonly modelID: string
}

export const key = (model: { providerID: string; modelID: string }) => `${model.providerID}:${model.modelID}`

/**
 * Две стороны отметок одним списком: о каждой модели — более поздняя, при равном времени —
 * `incoming`. Ничего не сменилось — возвращается сам `kept`.
 */
export function merge(kept: readonly Choice[], incoming: readonly Choice[]): readonly Choice[] {
  const all = new Map(kept.map((choice) => [key(choice), choice]))
  const news = incoming.filter((choice) => {
    const had = all.get(key(choice))
    if (had && (had.at ?? 0) > (choice.at ?? 0)) return false
    if (had && had.visibility === choice.visibility && had.at === choice.at) return false
    all.set(key(choice), choice)
    return true
  })
  return news.length ? [...all.values()] : kept
}

/** Включена ли модель: да, пока человек не выключил её сам. */
export function visible(choice: Visibility | undefined): boolean {
  return choice !== "hide"
}

/** Модели, которые предлагает список, в исходном порядке; `current` — модель в силе, она остаётся в списке. */
export function filter<M extends Candidate>(
  models: readonly M[],
  choices: readonly Choice[],
  current?: { providerID: string; modelID: string },
): M[] {
  const chosen = new Map(choices.map((choice) => [key(choice), choice.visibility]))
  const kept = current && key(current)
  return models.filter((model) => key(model) === kept || visible(chosen.get(key(model))))
}

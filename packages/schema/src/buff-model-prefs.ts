export * as BuffModelPrefs from "./buff-model-prefs.js"

import { Schema } from "effect"
import { define } from "./rpc.js"

/**
 * Какие модели предлагают списки выбора (#743, #1143): каждая модель из списка провайдера включена;
 * выключена только та, которую человек выключил в «Управлении моделями», и эта отметка остаётся.
 * Модель, выбранная в чате, остаётся в списке и выключенной. Отметки хранит окно (#584) и передаёт их
 * службе машины, чтобы редактор команд и субагентов и телефон (`models.list`) предлагали тот же набор,
 * что композер окна.
 */

export const Visibility = Schema.Literals(["show", "hide"])
export type Visibility = typeof Visibility.Type

export const Choice = Schema.Struct({ providerID: Schema.String, modelID: Schema.String, visibility: Visibility })
export type Choice = typeof Choice.Type

/** Отметки окна как они есть; служба хранит последний присланный список. */
export const Prefs = Schema.Struct({ user: Schema.Array(Choice) })
export type Prefs = typeof Prefs.Type

const portable = Schema.toStandardSchemaV1

export const Rpc = define({
  id: "buff.model-prefs",
  methods: {
    prefs: { input: portable(Schema.Struct({})), output: portable(Prefs) },
    setPrefs: { input: portable(Prefs), output: portable(Schema.Undefined) },
  },
  events: {},
})

export interface Candidate {
  readonly providerID: string
  readonly modelID: string
}

export const key = (model: { providerID: string; modelID: string }) => `${model.providerID}:${model.modelID}`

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

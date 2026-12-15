export * as BuffModelLists from "./buff-model-lists.js"

import { Schema } from "effect"
import { define } from "./rpc.js"

/**
 * Model lists from the providers themselves (#1143): ask one provider for its list now, and which
 * providers have no list to ask — their models are typed by hand.
 */

/** A refresh: the models the provider now has, or why the list did not come, in plain words. */
export const Refreshed = Schema.Union([
  Schema.Struct({ models: Schema.Number }),
  Schema.Struct({ error: Schema.String }),
])
export type Refreshed = typeof Refreshed.Type

const portable = Schema.toStandardSchemaV1

export const Rpc = define({
  id: "buff.model-lists",
  methods: {
    /** Ask the provider for its list now; returns when it has answered. */
    refresh: { input: portable(Schema.Struct({ providerID: Schema.String })), output: portable(Refreshed) },
    /** The providers whose list cannot be asked for: their models are typed by hand. */
    manual: { input: portable(Schema.Struct({})), output: portable(Schema.Array(Schema.String)) },
  },
  events: {},
})

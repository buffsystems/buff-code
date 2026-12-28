export * as ConfigThinkingBudget from "./thinking-budget.js"

import { Schema } from "effect"
import { NonNegativeInt, optional } from "../schema.js"

/**
 * Buff (#1301): how many tokens a model may think within one step before the step is closed with what
 * it has thought so far. Each thinking level has a budget of its own; a level not named has none.
 */
export class Info extends Schema.Class<Info>("Config.ThinkingBudget")({
  levels: Schema.Record(Schema.String, NonNegativeInt).pipe(optional).annotate({
    description:
      "Tokens of thinking per step for each thinking level (model variant id): `low`, `medium`, `high`…; 0 or absent — no limit",
  }),
  defaults: Schema.Record(Schema.String, Schema.String).pipe(optional).annotate({
    description:
      "The level a model thinks at when none is picked, per `provider/model`: its budget applies then. Absent — no limit without a picked level",
  }),
}) {}

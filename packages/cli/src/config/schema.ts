import { Config } from "@opencode/tui/config"
import { Schema } from "effect"

// Адрес схемы апстрима — для его генератора (`script/schema.ts`). В `cli.json` человека он не
// пишется (#1176): своей опубликованной схемы у Buff нет; строка `$schema` в готовом файле читается.
export const SchemaURL = "https://opencode.ai/v2/cli.json"

export const Info = Schema.Struct({
  $schema: Schema.optional(Schema.String).annotate({ description: "JSON Schema for CLI configuration" }),
  ...Config.Info.fields,
})
export type Info = Schema.Schema.Type<typeof Info>

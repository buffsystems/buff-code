export * as BuffModeTools from "./mode-tools.js"

import { Effect } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffChatPlugin } from "@opencode/schema/buff-chat-plugin"
import { BuffConnection } from "@opencode/schema/buff-connection"
import { BuffPlan } from "@opencode/schema/buff-plan"
import { BuffSetup } from "@opencode/schema/buff-setup"
import { anyMode } from "./connection.js"
import { TOOL as SETUP_FORM } from "./setup-form.js"

/**
 * Инструменты одного режима модель видит только в нём (#1125). Вне своего режима они отказывают при
 * вызове, а их описания шли модели в каждом запросе: инструменты Self-setup — около 5,5 тыс. токенов.
 * Проверки внутри самих инструментов остаются: вызов по старой памяти получает понятный отказ.
 */

const PLAN = "plan"

/** Меняют подключения, плагины чатов и спрашивают формой — только в Self-setup. */
const SETUP_ONLY: readonly string[] = [
  ...Object.values(BuffConnection.TOOLS).filter((tool) => !anyMode(tool)),
  ...Object.values(BuffChatPlugin.TOOLS),
  SETUP_FORM,
]

/** Инструменты, которые агенту не показываются. */
export function hidden(agent: string): string[] {
  return [
    // Вход в Self-setup — только снаружи; его инструменты — только внутри.
    ...(agent === BuffSetup.AGENT ? [BuffSetup.TOOL] : SETUP_ONLY),
    // Утверждение плана — только в режиме «План».
    ...(agent === PLAN ? [] : [BuffPlan.TOOL]),
  ]
}

/** Правила «запрещён целиком»: такие инструменты список инструментов хода пропускает. */
export function rules(agent: string) {
  return hidden(agent).map((action) => ({ action, resource: "*", effect: "deny" as const }))
}

export const Plugin = define({
  id: "buff.mode-tools",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.permission.hook("tools", (event) =>
      Effect.sync(() => {
        event.rules.push(...rules(event.agent))
      }),
    )
  }),
})

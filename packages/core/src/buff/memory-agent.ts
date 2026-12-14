export * as BuffMemoryAgent from "./memory-agent.js"

import type { Context } from "@opencode/plugin/effect/plugin"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Option } from "effect"
import { Agent } from "../agent.js"
import { BuffAgentMemory } from "./agent-memory.js"
import { BuffMemoryLimits } from "./memory-limits.js"
import { BuffMemoryStore } from "./memory-store.js"
import { BuffMemoryText } from "./memory-text.js"

/**
 * Своя память агента в работе (#1137; где она лежит и что это — agent-memory.ts): чей это чат, есть
 * ли у его агента своя память, и что о ней сказать модели. Память выключена — своей тоже нет.
 */
export interface Options {
  readonly where: BuffAgentMemory.Where
  readonly off: () => boolean
  readonly limits: () => BuffMemoryLimits.Limits
  /** Где своя память агента; не задано — из реестра агентов. */
  readonly scopeOf?: (agent: string) => Effect.Effect<BuffAgentMemory.Scope | undefined>
}

export const make = Effect.fnUntraced(function* (ctx: Context, options: Options) {
  const fs = yield* FSUtil.Service
  const registry = yield* Effect.serviceOption(Agent.Service)
  const scopeOf =
    options.scopeOf ??
    ((id: string) =>
      Option.isSome(registry)
        ? registry.value.get(Agent.ID.make(id)).pipe(Effect.map((info) => info?.memory))
        : Effect.succeed(undefined))
  /** Своя память агента: где и какая — или её нет. */
  const own = (id: string) =>
    scopeOf(id).pipe(
      Effect.map((scope) =>
        scope && !options.off() ? { scope, dir: BuffAgentMemory.dir(scope, id, options.where) } : undefined,
      ),
      Effect.catchCause(() => Effect.succeed(undefined)),
    )
  /** То же — по чату: память агента, который его ведёт. */
  const ownOfChat = (sessionID: string) =>
    ctx.session.get({ sessionID: sessionID as never }).pipe(
      Effect.flatMap((session) => own(String((session as { agent?: unknown } | undefined)?.agent ?? ""))),
      Effect.catchCause(() => Effect.succeed(undefined)),
    )
  /** Раздел системных инструкций агента о его памяти с её оглавлением; нет своей памяти — ничего. */
  const rules = (id: string) =>
    Effect.gen(function* () {
      const mine = yield* own(id)
      if (!mine) return undefined
      const index = yield* fs
        .readFileStringSafe(BuffMemoryStore.indexFile(mine.dir))
        .pipe(Effect.orElseSucceed(() => undefined))
      const review = BuffMemoryLimits.review(index ?? "", options.limits())
      return BuffAgentMemory.rules({
        agent: id,
        scope: mine.scope,
        index: review.fitted.text.trim() ? BuffMemoryText.fitted(review, options.limits()) : "",
      })
    })
  return { own, ownOfChat, rules }
})

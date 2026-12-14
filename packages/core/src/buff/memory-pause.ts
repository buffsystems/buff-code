export * as BuffMemoryPause from "./memory-pause.js"

import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { BuffDisabled } from "./disabled.js"
import { BuffMemoryState } from "./memory-state.js"
import { BuffMemoryText } from "./memory-text.js"

/**
 * Память, приостановленная в чате (#1137). Что приостановлено, хранится у пользователя — одно на
 * все открытые каталоги: чат остаётся приостановленным, куда бы он ни переехал и после перезапуска.
 * Порождённый чат (помощник, фоновая работа) приостановлен вместе с тем, кто его породил.
 */
export const make = Effect.fnUntraced(function* (ctx: Context, changed: Effect.Effect<void>) {
  // Тот же вид хранения, что у выключателей: «выключенное» здесь — чаты с приостановленной памятью.
  const stored = yield* BuffDisabled.make(ctx.storage, "paused-memory", changed)
  // Кто породил чат, не меняется: спросив раз, помним.
  const parents = new Map<string, string | undefined>()
  const chain = (sessionID: string) =>
    Effect.gen(function* () {
      for (let at: string | undefined = sessionID, hops = 0; at !== undefined && hops < 32; hops++) {
        if (!parents.has(at)) {
          const session: { parentID?: string } | undefined = yield* ctx.session
            .get({ sessionID: at as never })
            .pipe(Effect.orElseSucceed(() => undefined))
          // Чат не найден — не запоминаем: он может появиться позже.
          if (!session) break
          parents.set(at, session.parentID)
        }
        at = parents.get(at)
      }
    })
  const state = (sessionID: string) =>
    chain(sessionID).pipe(
      Effect.map(() => BuffMemoryState.paused(sessionID, stored.has, (id) => parents.get(id))),
      Effect.catchCause(() => Effect.succeed(BuffMemoryState.paused(sessionID, stored.has, () => undefined))),
    )
  // Модель узнаёт о перемене сообщением в чате; оно не запускает ответ.
  const tell = (sessionID: string, text: string) =>
    ctx.session.synthetic({ sessionID: sessionID as never, text, resume: false }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("failed to tell the chat about the memory pause", { cause })),
      Effect.asVoid,
    )
  return {
    state,
    /**
     * Приостановить или вернуть память в чате. Чат, приостановленный тем, кто его породил, сам
     * себя не включает: ответ — прежнее состояние с `inherited`.
     */
    set: (sessionID: string, paused: boolean) =>
      Effect.gen(function* () {
        const before = yield* state(sessionID)
        if (before.inherited || before.paused === paused) return before
        yield* stored.set(sessionID, !paused)
        yield* tell(sessionID, paused ? BuffMemoryText.paused.now : BuffMemoryText.paused.resumed)
        return { paused, inherited: false }
      }),
  }
})

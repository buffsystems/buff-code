export * as BuffMemoryPassOnce from "./memory-pass-once.js"

import { Deferred, Effect, Exit, Semaphore } from "effect"
import { BuffMemoryPassLedger } from "./memory-pass-ledger.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import type { BuffMemoryPassRun } from "./memory-pass-run.js"
import { BuffMemoryPassSeen } from "./memory-pass-seen.js"

/**
 * Один фоновый проход памяти от начала до строки журнала (#1137; когда ему идти и что после —
 * memory-pass-run.ts): вопрос «есть ли что сохранять», если он задан, чат роли, ожидание конца или
 * остановки, учёт сделанного и записи для ленты чата. Каталог памяти — один проход за раз.
 */
type Outcome = BuffMemoryPassLedger.Pass["outcome"]
const ZERO: BuffMemoryPassLedger.Tokens = { input: 0, output: 0, cache: 0, total: 0 }
const plus = (a: BuffMemoryPassLedger.Tokens, b: BuffMemoryPassLedger.Tokens) => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cache: a.cache + b.cache,
  total: a.total + b.total,
})

export function make(deps: BuffMemoryPassRun.Deps) {
  const ledger = deps.dirs[0]!
  const turn = Semaphore.makeUnsafe(1)
  // Просьбы остановить: чат → сигнал его проходу.
  const stops = new Map<string, Deferred.Deferred<void>>()

  /**
   * `gate` — вопрос перед проходом: на «нет» прохода не будет. `optedOut` — вопрос или проход
   * извлечения сообщили, что человек просил не пользоваться памятью в этом чате.
   */
  const pass = (kind: BuffMemoryPassRoles.Kind, parent: string, prompt: string, gate?: string) =>
    turn.withPermit(
      // Начатый проход доводится до записи в журнал, даже когда его останавливают.
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const started = deps.now()
          const before = yield* Effect.promise(() => BuffMemoryPassSeen.snapshot(deps.dirs))
          const stop = Deferred.makeUnsafe<void>()
          stops.set(parent, stop)
          let tokens = ZERO
          // Один чат роли: дождаться его — или остановки (просьбой либо вместе с движком).
          const step = (role: BuffMemoryPassRoles.Role, task: string) =>
            Effect.gen(function* () {
              const child = yield* deps.launch({ role, parent, prompt: task })
              const exit = yield* Effect.exit(
                restore(Effect.raceFirst(deps.wait(child), Deferred.await(stop).pipe(Effect.as(undefined)))),
              )
              const ended = Exit.isSuccess(exit) ? exit.value : undefined
              if (!ended) yield* deps.interrupt(child)
              else tokens = plus(tokens, ended.tokens)
              const outcome: Outcome | undefined = ended
                ? ended.ok
                  ? undefined
                  : "failed"
                : Exit.isSuccess(exit)
                  ? "cancelled"
                  : "interrupted"
              return { child, outcome, text: ended?.text ?? "" }
            })
          const asked = gate === undefined ? undefined : yield* step("gate", gate)
          const answer = asked && !asked.outcome ? BuffMemoryPassRoles.gateAnswer(asked.text) : undefined
          const refused: Outcome | undefined =
            asked?.outcome ?? (answer && !answer.writeLikely ? "no-write" : undefined)
          const worked = refused ? undefined : yield* step(kind, prompt)
          stops.delete(parent)
          const outcome: Outcome = refused ?? worked?.outcome ?? "done"
          const after = yield* Effect.promise(() => BuffMemoryPassSeen.snapshot(deps.dirs))
          yield* Effect.promise(() =>
            BuffMemoryPassLedger.record(ledger, {
              kind,
              chat: parent,
              started,
              finished: deps.now(),
              outcome,
              tokens,
              ...BuffMemoryPassLedger.changed(before, after),
              investigations: { done: 0, active: 0 },
            }),
          )
          const optedOut =
            (answer?.optedOut ?? false) ||
            (kind === "extraction" && !worked?.outcome && BuffMemoryPassRoles.passOptedOut(worked?.text ?? ""))
          return { outcome, optedOut }
        }),
      ),
    )

  return {
    pass,
    /** Остановить проход чата; не шёл — false. */
    cancel: (sessionID: string) =>
      Effect.suspend(() => {
        const stop = stops.get(sessionID)
        return stop ? Deferred.succeed(stop, undefined).pipe(Effect.as(true)) : Effect.succeed(false)
      }),
  }
}

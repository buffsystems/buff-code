export * as BuffMemoryPassTidy from "./memory-pass-tidy.js"

import { Effect } from "effect"
import { BuffMemoryPassLedger } from "./memory-pass-ledger.js"
import type { BuffMemoryPassOnce } from "./memory-pass-once.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import { BuffMemoryPassSeen } from "./memory-pass-seen.js"
import type { BuffMemoryPassRun } from "./memory-pass-run.js"
import { BuffMemoryPasses } from "./memory-passes.js"

/**
 * Уборка памяти (#1137; извлечение и общий порядок проходов — memory-pass-run.ts). Один проход по
 * обеим памятям — проекта и аккаунта: повтор между ними виден только так, и один запрос дешевле
 * двух. Срок у каждого каталога свой — по его журналу и его чатам (память аккаунта копит чаты всех
 * проектов), — и проход идёт, когда он пришёл хотя бы одному. Замок берётся на каждый каталог:
 * два движка (два проекта) одну память вместе не убирают. Расход записан в журнале проекта;
 * остальным каталогам — отметка без расхода, с которой идёт их срок.
 */
type Result = BuffMemoryPassRun.Result

export function make(
  deps: BuffMemoryPassRun.Deps,
  run: {
    readonly pass: ReturnType<typeof BuffMemoryPassOnce.make>["pass"]
    readonly guarded: (key: string, run: Effect.Effect<Result>) => Effect.Effect<Result>
    readonly today: () => string
  },
) {
  const ledger = deps.dirs[0]!
  const { pass, guarded, today } = run
  // Замок на каждый каталог, в одном порядке у всех движков; не дался один — отданы и взятые.
  const lockAll = async (dirs: readonly string[]) => {
    const held: { release: () => Promise<unknown> }[] = []
    const release = async () => void (await Promise.all(held.map((lock) => lock.release())))
    for (const dir of dirs.toSorted()) {
      const lock = await BuffMemoryPassLedger.lock(dir, { now: deps.now(), pid: deps.pid })
      if (!lock) return release().then(() => undefined)
      held.push(lock)
    }
    return { release }
  }

  /** Уборка, если пришло её время; `sessionID` — чат, чей ход её вызвал. */
  return (sessionID: string): Effect.Effect<Result> =>
    guarded(
      `consolidation:${ledger}`,
      Effect.gen(function* (): Effect.fn.Return<Result> {
        const index = yield* deps.index()
        const settings = deps.settings()
        const memory = yield* deps.memory(sessionID)
        // Срок у каждого каталога свой; проход идёт, когда он пришёл хотя бы одному.
        const verdicts = yield* Effect.forEach(index.dirs, (dir) =>
          Effect.gen(function* () {
            const chats = (yield* deps.chatsSince.get(dir)).length
            const last = (yield* Effect.promise(() => BuffMemoryPassLedger.summary(dir))).lastConsolidation
            const before = yield* deps.tidied.get(dir)
            const now = yield* Effect.promise(() => BuffMemoryPassSeen.fingerprint(dir))
            const verdict = BuffMemoryPasses.consolidate({
              settings,
              memory,
              now: deps.now(),
              last,
              chats,
              memories: index.memories,
              changed: before !== now,
            })
            return { verdict, chats }
          }),
        )
        const first = verdicts[0]
        if (!first) return { ran: false, why: "memory-off" }
        if (!verdicts.some((item) => item.verdict.run)) {
          if (!first.verdict.run && first.verdict.why === "few-chats")
            yield* deps.log?.(
              `memory consolidation: ${first.chats} chats since the last one, need ${settings.consolidationMinChats}`,
            ) ?? Effect.void
          return first.verdict.run ? { ran: false, why: "not-due" } : { ran: false, why: first.verdict.why }
        }
        const locks = yield* Effect.promise(() => lockAll(index.dirs))
        if (!locks) return { ran: false, why: "locked" }
        const started = deps.now()
        const done = yield* pass(
          "consolidation",
          sessionID,
          BuffMemoryPassRoles.consolidationTask({
            date: today(),
            directory: deps.directory,
            index: index.text,
            over: index.over,
          }),
        ).pipe(Effect.ensuring(Effect.promise(() => locks.release())))
        if (done.outcome !== "done") return { ran: false, why: done.outcome }
        // Расход записан в журнале проекта; остальным каталогам — отметка, с которой идёт их срок.
        const finished = deps.now()
        yield* Effect.promise(async () => {
          for (const dir of index.dirs)
            if (dir !== ledger) await BuffMemoryPassLedger.covered(dir, ledger, { started, finished })
        })
        yield* deps.chatsSince.reset(index.dirs)
        // Отпечаток после уборки: следующая пойдёт, только когда память снова изменится.
        for (const dir of index.dirs) yield* deps.tidied.set(dir, yield* Effect.promise(() => BuffMemoryPassSeen.fingerprint(dir)))
        return { ran: true }
      }),
    )
}

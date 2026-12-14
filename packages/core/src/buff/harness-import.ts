export * as BuffHarnessImportPlugin from "./harness-import.js"

import { Effect } from "effect"
import type { Scope } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { BuffHarnessImportService } from "./harness-import-service.js"

/**
 * Перенос настроек Claude Code и Codex (#1138): RPC для окна и консоли — найти, перенести, не
 * переносить, ответ, ход переноса чатов — и события: ход чатов и «ответ дан» (предложение
 * закрывается везде, где открыто). Проект — каталог вызова, если другой не назван.
 */

export const Plugin = define<BuffHarnessImportService.Service | Scope.Scope>({
  id: "buff.harnessImport",
  effect: Effect.fn(function* (ctx) {
    const service = yield* BuffHarnessImportService.Service
    const where = (input: { scope: BuffHarnessImport.Scope; directory?: string }) => ({
      scope: input.scope,
      directory: input.directory ?? ctx.location.directory,
    })
    // Сбой — отказ со словами для человека, а не падение каталога.
    const via = <A>(call: { error: (kind: "refused", message: string, data: {}) => unknown }, body: () => Promise<A>) =>
      Effect.tryPromise({ try: body, catch: (err) => err }).pipe(
        Effect.catch((err) =>
          Effect.fail(call.error("refused", err instanceof Error ? err.message : String(err), {}) as never),
        ),
      )
    const registration = yield* ctx.rpc
      .register(BuffHarnessImport.Rpc, {
        scan: (input, call) => via(call, () => service.scan(where(input))),
        apply: (input, call) => via(call, () => service.apply(where(input), input.picked)),
        decline: (input, call) => via(call, () => service.decline(where(input)).then(() => ({}))),
        state: (input, call) => via(call, async () => ({ answer: await service.state(where(input)) })),
        chats: (_input, call) => via(call, () => service.chats()),
      })
      .pipe(Effect.orDie)
    const stop = service.watch((change) => {
      const sent =
        change.type === "chats"
          ? registration.events.emit("chats", change.job)
          : registration.events.emit("answered", {
              scope: change.scope,
              ...(change.projectID ? { projectID: change.projectID } : {}),
              answer: change.answer,
            })
      Effect.runFork(sent.pipe(Effect.ignore))
    })
    yield* Effect.addFinalizer(() => Effect.sync(stop))
  }),
})

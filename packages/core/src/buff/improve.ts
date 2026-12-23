export * as BuffImprovePlugin from "./improve.js"

import { Effect } from "effect"
import type { Scope } from "effect"
import { RefusalError } from "@buff/mobile-protocol"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffImprove } from "@opencode/schema/buff-improve"
import { BuffImproveService } from "./improve-service.js"

/**
 * «Помочь улучшить модель» (#1237): RPC для окна и консоли. Работу ведёт служба процесса; плагин
 * каталога только передаёт — и говорит открытым клиентам, что состояние сменилось.
 */

export const Plugin = define<BuffImproveService.Service | Scope.Scope>({
  id: "buff.improve",
  effect: Effect.fn(function* (ctx) {
    const improve = yield* BuffImproveService.Service
    const via = <A>(
      call: { error: (kind: "refused", message: string, data: {}) => unknown },
      body: () => Promise<A> | A,
    ) =>
      Effect.tryPromise({ try: async () => body(), catch: (err) => err }).pipe(
        Effect.catch((err) =>
          err instanceof RefusalError ? Effect.fail(call.error("refused", err.message, {}) as never) : Effect.die(err),
        ),
      )
    const done = () => ({})
    const registration = yield* ctx.rpc
      .register(BuffImprove.Rpc, {
        status: (_input, call) => via(call, () => improve.status()),
        chats: (_input, call) => via(call, () => improve.chats()),
        answer: ({ answer }, call) => via(call, () => improve.answer(answer).then(done)),
        send: ({ chats }, call) => via(call, () => improve.send(chats).then(done)),
        sent: (_input, call) => via(call, () => improve.sent()),
        remove: ({ id, machine }, call) => via(call, () => improve.remove(id, machine).then(done)),
        removeAll: (_input, call) => via(call, () => improve.removeAll().then(done)),
      })
      .pipe(Effect.orDie)
    const stop = improve.watch(() => void Effect.runFork(registration.events.emit("changed", {}).pipe(Effect.ignore)))
    yield* Effect.addFinalizer(() => Effect.sync(stop))
  }),
})

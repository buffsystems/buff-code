export * as BuffChatImportPlugin from "./chat-import.js"

import { Effect } from "effect"
import type { Scope } from "effect"
import { RefusalError } from "@buff/mobile-protocol"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffChatImport } from "@opencode/schema/buff-chat-import"
import { BuffChatImportService } from "./chat-import-service.js"

/**
 * Импорт переписок (#973): RPC для окна и консоли — начать, список, запись, удалить, промпт памяти и
 * его ответ — и событие с изменившейся записью. Импорт ведёт служба процесса.
 */

export const Plugin = define<BuffChatImportService.Service | Scope.Scope>({
  id: "buff.chatImport",
  effect: Effect.fn(function* (ctx) {
    const imports = yield* BuffChatImportService.Service
    const via = <A>(call: { error: (kind: "refused", message: string, data: {}) => unknown }, body: () => Promise<A>) =>
      Effect.tryPromise({ try: body, catch: (err) => err }).pipe(
        Effect.catch((err) =>
          err instanceof RefusalError ? Effect.fail(call.error("refused", err.message, {}) as never) : Effect.die(err),
        ),
      )
    const registration = yield* ctx.rpc
      .register(BuffChatImport.Rpc, {
        upload: (input, call) => via(call, () => imports.upload(input).then(() => ({}))),
        start: (input, call) => via(call, () => imports.start(input)),
        list: (_input, call) => via(call, () => imports.list()),
        get: ({ id }, call) => via(call, () => imports.get(id)),
        remove: ({ id }, call) => via(call, () => imports.remove(id).then(() => ({}))),
        memoryPrompt: (_input, call) => via(call, async () => ({ text: imports.memoryPrompt() })),
        memoryAdd: ({ text }, call) => via(call, () => imports.memoryAdd(text)),
      })
      .pipe(Effect.orDie)
    const stop = imports.watch((change) => {
      Effect.runFork(registration.events.emit("changed", change).pipe(Effect.ignore))
    })
    yield* Effect.addFinalizer(() => Effect.sync(stop))
  }),
})

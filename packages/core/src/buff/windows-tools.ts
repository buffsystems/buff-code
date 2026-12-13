export * as BuffWindowsToolsPlugin from "./windows-tools.js"

import { Effect } from "effect"
import type { Scope } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffWindowsTools } from "@opencode/schema/buff-windows-tools"
import { BuffWindowsToolsService } from "./windows-tools-service.js"

/**
 * Инструменты для команд в Windows (#1135): каталог запускает установку (в фоне, один раз на
 * процесс) и отдаёт окну и консоли её состояние, «Скачать заново» и «Удалить»; событие `changed`
 * несёт само состояние.
 */
export const Plugin = define<BuffWindowsToolsService.Service | Scope.Scope>({
  id: "buff.windows-tools",
  effect: Effect.fn(function* (ctx) {
    const tools = yield* BuffWindowsToolsService.Service
    tools.start()
    const registration = yield* ctx.rpc
      .register(BuffWindowsTools.Rpc, {
        status: () => Effect.sync(() => tools.status()),
        install: () => Effect.promise(() => tools.install()),
        remove: () => Effect.promise(() => tools.remove()),
      })
      .pipe(Effect.orDie)
    const stop = tools.watch((status) => {
      Effect.runFork(registration.events.emit("changed", status).pipe(Effect.ignore))
    })
    yield* Effect.addFinalizer(() => Effect.sync(stop))
  }),
})

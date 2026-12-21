export * as ClaudeRpcPlugin from "./rpc-plugin.js"

import { define } from "@opencode/plugin/effect/plugin"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { Effect } from "effect"
import type { Scope } from "effect"
import { Model } from "../../model.js"
import { Provider } from "../../provider.js"
import { KV } from "../../kv.js"
import { Session } from "../../session.js"
import { SessionSchema } from "../../session/schema.js"
import { BuffClaudeMirror } from "../claude-mirror-service.js"
import { ClaudeCli } from "./cli.js"
import { ClaudeHistory } from "./history.js"
import type { ClaudeProtocol } from "./protocol.js"
import { ClaudeStatus } from "./status.js"
import { ClaudeSwitch } from "./switched.js"

/**
 * Claude Code для клиентов (#1174): вход, срок, лимиты плана; сессии, запущенные на компьютере не
 * из Buff Code, — увидеть, остановить и открыть чатом Buff Code. Такой чат идёт за сессией
 * (#1198): продолжают её в Claude Code, а в Buff Code — веткой чата или новым чатом.
 */

/** Как давно спрошенное состояние ещё годится клиенту, мс. */
const STATUS_AGE = 60_000

/** Модель Claude Code для продолжения: та же, что отвечала в сессии, иначе — первая в его списке. */
export function pick(models: ReadonlyArray<ClaudeProtocol.ListedModel>, answered: string | undefined) {
  const same = models.find((model) => answered !== undefined && (model.resolvedModel ?? model.value) === answered)
  const family = models.find(
    (model) => answered !== undefined && model.value !== "default" && answered.includes(model.value),
  )
  return (same ?? family ?? models[0])?.value
}

export const Plugin = define<BuffClaudeMirror.Service | KV.Service | Session.Service | Scope.Scope>({
  id: "buff.claude-code",
  effect: Effect.fn(function* (ctx) {
    const mirror = yield* BuffClaudeMirror.Service
    const sessions = yield* Session.Service
    let announce: Effect.Effect<void> = Effect.void
    const chosen = yield* ClaudeSwitch.open(Effect.suspend(() => announce))
    // Выключенного не спрашивают; если его и нет на компьютере, говорится это.
    const off = () => chosen.off() && ClaudeCli.binary() !== undefined

    // Тип назван явно: иначе он выводится через чаты и замыкается на список плагинов.
    const resume = (session: string): Effect.Effect<{ sessionID?: string }> =>
      Effect.gen(function* () {
        const brought = yield* Effect.promise(() => mirror.open(session).catch(() => undefined))
        if (!brought) return {}
        // Чат уже идёт за этой сессией — он и открывается; модель ему выбрана в прошлый раз.
        if (!brought.brought) return { sessionID: brought.sessionID }
        // Модель — для ветки: её продолжит Claude Code, если человек ответвит чат.
        const listed = (yield* ClaudeStatus.ask(STATUS_AGE)).inquiry.initialized?.models ?? []
        const model = pick(listed, brought.model)
        if (model)
          yield* sessions
            .switchModel({
              sessionID: SessionSchema.ID.make(brought.sessionID),
              model: { providerID: Provider.ID.make(ClaudeHistory.PROVIDER), id: Model.ID.make(model) },
            })
            .pipe(Effect.ignore)
        return { sessionID: brought.sessionID }
      })

    const registration = yield* ctx.rpc
      .register(BuffClaudeCode.Rpc, {
        status: (input) =>
          off()
            ? Effect.succeed({ state: "off" as const, windows: [], apiKey: false })
            : ClaudeStatus.ask(input.refresh ? 0 : STATUS_AGE).pipe(
                Effect.map((asked) => ClaudeStatus.compose({ ...asked, env: process.env })),
              ),
        running: () =>
          off()
            ? Effect.succeed({ sessions: [] })
            : ClaudeCli.agents().pipe(Effect.map((text) => ({ sessions: ClaudeStatus.running(text, ClaudeCli.own) }))),
        continue: (input) => resume(input.session),
        stop: (input) => ClaudeStatus.stop(input.pid).pipe(Effect.map((stopped) => ({ stopped }))),
        enable: (input) => chosen.set(input.enabled).pipe(Effect.as(undefined)),
      })
      .pipe(Effect.orDie)
    announce = registration.events.emit("changed", {}).pipe(Effect.ignore)
  }),
})

export * as ClaudeTasksPlugin from "./tasks-plugin.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect, Queue } from "effect"
import type { Scope } from "effect"
import { Session } from "../../session.js"
import { SessionSchema } from "../../session/schema.js"
import { ClaudeHistory } from "./history.js"
import { ClaudeTasks } from "./tasks.js"

/**
 * Субагенты и фоновые команды Claude Code в чатах Buff Code (#1174). Субагенту заводится дочерний
 * чат — он читает сообщения субагента по мере работы (`ClaudeTurn`); о завершении задачи в чат
 * ложится отметка тем же видом, что о своей фоновой работе, и с ней задача уходит из «Фоновой
 * работы». Ход, который Claude Code начинает сам после своей задачи, чат читает, проснувшись.
 */

/** Отметка о завершении — теми же словами, что у фоновой работы Buff Code. */
export function notice(event: Extract<ClaudeTasks.Event, { type: "finished" }>) {
  const state = event.status === "completed" ? "completed" : event.status === "stopped" ? "cancelled" : "error"
  const task = event.task
  const text = event.summary || task.description
  if (task.kind === "agent")
    return {
      description: task.description,
      text: `<subagent sessionID="${task.publicID}" state="${state}" description="${task.description}">\n${text}\n</subagent>`,
      metadata: { source: "subagent", childID: task.publicID, state, engine: ClaudeHistory.PROVIDER },
    }
  return {
    description: task.description,
    text: `<shell id="${task.publicID}" state="${state}">\n${text}\n</shell>`,
    metadata: { source: "shell", shellID: task.publicID, state, engine: ClaudeHistory.PROVIDER },
  }
}

export const Plugin = define<Session.Service | Scope.Scope>({
  id: "buff.claude-tasks",
  effect: Effect.fn(function* (ctx) {
    const sessions = yield* Session.Service
    const events = yield* Queue.unbounded<ClaudeTasks.Event>()
    yield* Effect.acquireRelease(
      Effect.sync(() => ClaudeTasks.subscribe((event) => Queue.offerUnsafe(events, event))),
      (remove) => Effect.sync(remove),
    )

    // Тип назван явно: иначе он выводится через чаты и замыкается на список плагинов.
    const handle = (event: ClaudeTasks.Event): Effect.Effect<void> =>
      Effect.gen(function* () {
        const parentID = SessionSchema.ID.make(event.parent)
        const parent = yield* sessions.get(parentID)
        // Плагин есть у каждой открытой папки, а событие — одно: его берёт папка чата.
        if (parent.location.directory !== ctx.location.directory) return
        if (event.type === "turn") return yield* sessions.resume(parentID)
        if (event.type === "finished") {
          // Отметка будит чат, чтобы лечь в ленту; шага не будет, если Claude Code сам хода не начал
          // (`ClaudeTurn.idle`).
          yield* sessions.synthetic({ sessionID: parentID, ...notice(event) })
          return
        }
        if (event.task.kind !== "agent") return
        const child = yield* sessions.create({
          id: SessionSchema.ID.make(event.task.publicID),
          parentID,
          title: event.task.description || undefined,
          model: parent.model,
          permissions: parent.permissions,
        })
        yield* sessions.prompt({ sessionID: child.id, text: event.task.prompt ?? event.task.description })
      }).pipe(Effect.ignore)

    yield* Queue.take(events).pipe(Effect.flatMap(handle), Effect.forever, Effect.forkScoped)
  }),
})

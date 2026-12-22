export * as BuffBackgroundStop from "./background.js"

import { Effect, Queue } from "effect"
import type { Scope } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffBackground } from "@opencode/schema/buff-background"
import { Shell } from "@opencode/schema/shell"
import { Job } from "../job.js"
import { BackgroundChanges } from "./background-changes.js"
import { ClaudeTasks } from "./claude/tasks.js"
import { Session } from "../session.js"
import { SessionSchema } from "../session/schema.js"
import { Shell as ShellService } from "../shell.js"

/**
 * Остановка фоновой работы человеком (#456). Команду модели останавливает отмена её задания —
 * процесс завершается вместе с ним, а модель получает «cancelled» без пробуждения
 * (`BuffBackground.afterStop`). Агента — прерывание его сессии и отмена задания. Без задания:
 * сессию агента прерывают, а команду, которую человек запустил сам (`!`), удаляют.
 */

export interface Deps {
  readonly job: (
    id: string,
  ) => Effect.Effect<{ readonly type: string; readonly status: string; readonly started_at?: number } | undefined>
  readonly cancel: (id: string) => Effect.Effect<unknown>
  readonly interrupt: (id: string) => Effect.Effect<unknown>
  readonly removeShell: (id: string) => Effect.Effect<unknown>
}

export const stop = Effect.fnUntraced(function* (deps: Deps, id: string) {
  // Buff (#1174): субагента и фоновую команду Claude Code останавливает сам Claude Code.
  const claude = ClaudeTasks.running.get(id)
  if (claude) {
    yield* claude.stop
    return { stopped: true }
  }
  const job = yield* deps.job(id)
  if (!job) {
    // Идентификатор команды начинается с «sh_» (`Shell.ID`), всё прочее — сессия агента.
    yield* id.startsWith("sh_") ? deps.removeShell(id) : deps.interrupt(id)
    return { stopped: true }
  }
  if (job.status !== "running") return { stopped: false }
  if (job.type === "subagent") yield* deps.interrupt(id)
  yield* deps.cancel(id)
  return { stopped: true }
})

/**
 * Чаты, чья фоновая работа ещё идёт (#1215). Запись о работе живёт, пока о её конце не сказано
 * чату, поэтому идёт ли она на самом деле — решает само задание.
 */
export const waiting = Effect.fnUntraced(function* (deps: {
  readonly pending: Effect.Effect<readonly Job.Background[]>
  readonly job: Deps["job"]
}) {
  const own = (yield* Effect.forEach(yield* deps.pending, (item) =>
    deps.job(item.id).pipe(Effect.map((job) => (job?.status === "running" ? [ownTask(item, job.started_at)] : []))),
  )).flat()
  const claude = [...ClaudeTasks.running].flatMap(([id, { parent, background }]): BuffBackground.Task[] =>
    background
      ? [
          {
            id,
            sessionID: parent,
            kind: background.kind === "agent" ? "agent" : "command",
            title: background.description,
            started: background.started,
          },
        ]
      : [],
  )
  const parents = Array.from(ClaudeTasks.running.values(), (task) => task.parent)
  return {
    sessions: [...new Set([...own.map((task) => task.sessionID), ...parents])],
    /** Сами задачи (#1226): сколько их у чата, что запущено и с какого времени. */
    tasks: [...own, ...claude],
  }
})

const ownTask = ({ id, recovery }: Job.Background, started?: number): BuffBackground.Task => ({
  id,
  sessionID: BackgroundChanges.chatOf(recovery),
  kind: recovery.kind === "shell" ? "command" : "agent",
  title: recovery.kind === "shell" ? recovery.command : recovery.description,
  ...(started === undefined ? {} : { started }),
})

export const Plugin = define<Job.Service | Session.Service | ShellService.Service | Scope.Scope>({
  id: "buff.background",
  effect: Effect.fn(function* (ctx) {
    const jobs = yield* Job.Service
    const sessions = yield* Session.Service
    const shells = yield* ShellService.Service
    const deps: Deps = {
      job: (id) => jobs.get(id),
      cancel: (id) => jobs.cancel(id),
      interrupt: (id) => sessions.interrupt(SessionSchema.ID.make(id)),
      removeShell: (id) => shells.remove(Shell.ID.make(id)).pipe(Effect.ignore),
    }
    const registration = yield* ctx.rpc
      .register(BuffBackground.Rpc, {
        stop: ({ id }) => stop(deps, id),
        waiting: () => waiting({ pending: jobs.pendingBackground, job: deps.job }),
      })
      .pipe(Effect.orDie)
    // Работа началась, кончилась или остановлена (#1226) — клиентам называют её чат.
    const changes = yield* Queue.unbounded<string>()
    const told = (session: string) => void Queue.offerUnsafe(changes, session)
    yield* Effect.acquireRelease(
      Effect.sync(() => [
        BackgroundChanges.subscribe(told),
        ClaudeTasks.subscribe((event) => (event.type === "turn" ? undefined : told(event.parent))),
      ]),
      (stops) => Effect.sync(() => stops.forEach((off) => off())),
    )
    yield* Queue.take(changes).pipe(
      Effect.flatMap((sessionID) => registration.events.emit("changed", { sessionID })),
      Effect.ignore,
      Effect.forever,
      Effect.forkScoped,
    )
  }),
})

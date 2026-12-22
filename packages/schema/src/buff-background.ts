export * as BuffBackground from "./buff-background.js"

import { Schema } from "effect"
import { define } from "./rpc.js"
import { BuffI18n } from "./buff-i18n.js"

/**
 * Фоновая работа (#456): команды и агенты, которые модель отправила в фон. Человек видит их со
 * временем работы и может остановить — в окне и в консоли. Остановленная человеком работа не
 * будит модель: отметка ложится в историю, и модель увидит её в следующем ходе. Работа,
 * завершившаяся сама, будит модель, как раньше.
 */

const portable = Schema.toStandardSchemaV1

/** Идущая фоновая задача (#1226): команда или агент, чей это чат и с какого времени (мс). */
export const Task = Schema.Struct({
  id: Schema.String,
  sessionID: Schema.String,
  kind: Schema.Literals(["command", "agent"]),
  title: Schema.String,
  started: Schema.optionalKey(Schema.Number),
})
export type Task = typeof Task.Type

/** Сколько фоновых задач у каждого чата. */
export function counts(tasks: readonly Task[]): Map<string, number> {
  return tasks.reduce(
    (all, { sessionID }) => all.set(sessionID, (all.get(sessionID) ?? 0) + 1),
    new Map<string, number>(),
  )
}

export const Rpc = define({
  id: "buff.background",
  methods: {
    /** Остановить фоновую команду или агента по идентификатору (команды — `sh_…`, агента — его сессии). */
    stop: {
      input: portable(Schema.Struct({ id: Schema.String })),
      output: portable(Schema.Struct({ stopped: Schema.Boolean })),
    },
    /** Чаты, чья фоновая работа ещё идёт (#1215): когда она кончится, такой чат продолжит сам. */
    waiting: {
      input: portable(Schema.Undefined),
      output: portable(
        // `tasks` — с #1226: служба старше его не говорит.
        Schema.Struct({ sessions: Schema.Array(Schema.String), tasks: Schema.optionalKey(Schema.Array(Task)) }),
      ),
    },
  },
  /** Фоновая работа чата началась, кончилась или остановлена — событий хода при этом может не быть. */
  events: { changed: { schema: portable(Schema.Struct({ sessionID: Schema.optionalKey(Schema.String) })) } },
})

/** События, после которых `waiting` может ответить иначе: фоновая работа начинается в ходе, а конец её будит чат. */
export const WAITING_CHANGES = [
  "rpc.buff.background.changed",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
] as const

/** Отменённую фоновую работу отменяет только человек (или её сессию останавливают нарочно). */
export function afterStop(status: string, text: string): { readonly resume?: false; readonly text: string } {
  return status === "cancelled" ? { resume: false, text: `${text}: stopped by the user.` } : { text }
}

/** Сколько идёт работа — коротко: «42 s» / «42 с», «3 min 05 s», «1 h 02 min». */
export function elapsed(ms: number, t: BuffI18n.T = BuffI18n.english): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const two = (value: number) => String(value).padStart(2, "0")
  if (seconds < 60) return t("{s} s", { s: seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t("{m} min {s} s", { m: minutes, s: two(seconds % 60) })
  return t("{h} h {m} min", { h: Math.floor(minutes / 60), m: two(minutes % 60) })
}

/** Время от начала до `now`; без начала — ничего. */
export function since(started: number | undefined, now: number, t: BuffI18n.T = BuffI18n.english): string | undefined {
  return started === undefined ? undefined : elapsed(now - started, t)
}

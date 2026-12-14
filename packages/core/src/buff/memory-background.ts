export * as BuffMemoryBackground from "./memory-background.js"

import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect, Option, Stream } from "effect"
import type { Scope } from "effect"
import { Bus } from "../bus.js"
import { Session } from "../session.js"
import { SessionEvent } from "../session/event.js"
import { BuffMemoryPassChat } from "./memory-pass-chat.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import { BuffMemoryPassRun } from "./memory-pass-run.js"
import { BuffMemoryPasses } from "./memory-passes.js"

/**
 * Фоновые проходы памяти в движке (#1137): роли-агенты и запуск после хода.
 * Как идёт проход — memory-pass-run.ts; его чат в движке — memory-pass-chat.ts.
 */
export interface Options {
  /** Каталоги памяти: проекта (если есть) и аккаунта; первый — где журнал и замок. */
  readonly dirs: readonly string[]
  readonly settings: () => BuffMemoryPasses.Settings
  /** Память выключена / приостановлена в этом чате. */
  readonly off: () => boolean
  readonly paused: (sessionID: string) => Effect.Effect<boolean>
  /** Каталог проекта (рабочий каталог чата). */
  readonly directory: string
  /** Что сейчас в памяти — обе памяти, записи с номерами (см. `BuffMemoryPassRun.Deps.index`). */
  readonly index: BuffMemoryPassRun.Deps["index"]
}

const CURSORS = "memory-pass-cursors"
const CHATS = "memory-pass-chats"
const OWED = "memory-pass-owed"
const OPTED_OUT = "memory-pass-opted-out"

export interface Wired {
  /** Чат фонового прохода: он получает только своё задание — без файлов инструкций и оглавления чата. */
  readonly isPass: (sessionID: string) => boolean
}

// Тип назван явно: иначе он выводился бы через весь Session и замыкался на реестр плагинов.
export const wire: (ctx: Context, options: Options) => Effect.Effect<Wired, never, Scope.Scope> = Effect.fnUntraced(
  function* (ctx: Context, options: Options) {
    // Хранилище пользователя общее для всех открытых каталогов: каждое чтение и запись — заново.
    const stored = <A>(key: string, fallback: A) =>
      ctx.storage.get(key).pipe(
        Effect.map((value) => (value ?? fallback) as A),
        Effect.catchCause(() => Effect.succeed(fallback)),
      )
    const keep = <A>(key: string, fallback: A, change: (value: A) => A) =>
      stored(key, fallback).pipe(
        Effect.flatMap((value) => ctx.storage.set(key, change(value) as never)),
        Effect.catchCause(() => Effect.void),
      )
    const ledger = options.dirs[0]!
    const settings = options.settings

    // Роли проходов — скрытые агенты; их права повторены в чате прохода (см. memory-pass-roles.ts).
    yield* ctx.agent.transform((editor) => {
      for (const role of ["gate", "extraction", "consolidation"] as const)
        editor.update(BuffMemoryPassRoles.AGENTS[role], (agent) => {
          agent.system = BuffMemoryPassRoles.role(role)
          agent.mode = "subagent"
          agent.hidden = true
          // Извлечению — сколько шагов задано; дальше проход останавливается. У вопроса инструментов нет.
          if (role === "extraction") agent.steps = settings().extractionMaxSteps
          agent.permissions.push(...BuffMemoryPassRoles.rulesOf(role))
        })
    })

    const sessions: Option.Option<BuffMemoryPassChat.Sessions> = yield* Effect.serviceOption(Session.Service)
    const bus = yield* Effect.serviceOption(Bus.Service)
    const chat = Option.isSome(sessions) ? BuffMemoryPassChat.make(sessions.value) : undefined

    // Вызов, которому нужно подтверждение человека, в чате прохода получает отказ: ответить некому.
    yield* ctx.permission.hook("evaluate", (event) =>
      Effect.sync(() => {
        if (event.effect !== "ask" || !chat?.launched.has(String(event.sessionID))) return
        event.effect = "deny"
        event.message = BuffMemoryPassRoles.denied()
      }),
    )

    const run =
      chat && Option.isSome(bus)
        ? BuffMemoryPassRun.make({
            now: () => Date.now(),
            pid: process.pid,
            settings,
            memory: (sessionID) =>
              Effect.gen(function* () {
                if (options.off()) return "off" as const
                if (yield* options.paused(sessionID)) return "paused" as const
                const writable = yield* Effect.promise(() => BuffMemoryPassChat.writable(ledger))
                return writable ? ("on" as const) : ("read-only" as const)
              }),
            chat: chat.chat,
            messages: chat.messages,
            cursor: {
              get: (sessionID) => stored<Record<string, string>>(CURSORS, {}).pipe(Effect.map((all) => all[sessionID])),
              set: (sessionID, messageID) =>
                keep<Record<string, string>>(CURSORS, {}, (all) => ({ ...all, [sessionID]: messageID })),
            },
            // За каким чатом остался проход и в каком каталоге памяти: каталог ведёт свой движок.
            owed: {
              add: (sessionID) => keep<Record<string, string>>(OWED, {}, (all) => ({ ...all, [sessionID]: ledger })),
              remove: (sessionID) =>
                keep<Record<string, string>>(OWED, {}, (all) =>
                  Object.fromEntries(Object.entries(all).filter(([id]) => id !== sessionID)),
                ),
            },
            // Чаты, где человек отказался от памяти: флаг ставится навсегда, снимать его некому.
            optedOut: {
              get: (sessionID) =>
                stored<Record<string, true>>(OPTED_OUT, {}).pipe(Effect.map((all) => all[sessionID] === true)),
              set: (sessionID) => keep<Record<string, true>>(OPTED_OUT, {}, (all) => ({ ...all, [sessionID]: true })),
            },
            dirs: options.dirs,
            directory: options.directory,
            index: options.index,
            // Счёт чатов — у каждого каталога памяти свой: память аккаунта копит чаты всех проектов.
            chatsSince: {
              get: (dir) => stored<Record<string, string[]>>(CHATS, {}).pipe(Effect.map((all) => all[dir] ?? [])),
              add: (sessionID) =>
                keep<Record<string, string[]>>(CHATS, {}, (all) => ({
                  ...all,
                  ...Object.fromEntries(
                    options.dirs
                      .filter((dir) => !all[dir]?.includes(sessionID))
                      .map((dir) => [dir, [...(all[dir] ?? []), sessionID]]),
                  ),
                })),
              reset: (dirs) =>
                keep<Record<string, string[]>>(CHATS, {}, (all) => ({
                  ...all,
                  ...Object.fromEntries(dirs.map((dir) => [dir, []])),
                })),
            },
            launch: chat.launch,
            wait: chat.wait,
            interrupt: chat.interrupt,
            log: (line) => Effect.logDebug(line),
          })
        : undefined

    const background = <A>(effect: Effect.Effect<A>) =>
      effect.pipe(
        Effect.catchCause((cause) => Effect.logWarning("memory background pass failed", { cause })),
        Effect.forkScoped,
        Effect.asVoid,
      )
    // Завершённый ход чата — повод для извлечения, а за ним, если пришло время, для уборки.
    // Каждый проход — своим волокном: следующий ход человека его не ждёт.
    const afterTurn = (sessionID: string) =>
      Effect.gen(function* () {
        if (!run) return
        const done = yield* run.afterTurn(sessionID)
        if (!done.ran && (done.why === "subagent-chat" || done.why === "no-chat")) return
        yield* run.consolidate(sessionID)
      })
    if (run && Option.isSome(bus)) {
      yield* bus.value.subscribe([SessionEvent.Execution.Succeeded]).pipe(
        Stream.runForEach((event) => background(afterTurn(String(event.data.sessionID)))),
        Effect.forkScoped({ startImmediately: true }),
      )
      // Проходы, прерванные остановкой движка, идут сейчас: курсор их чатов не сдвинут.
      const owed = yield* stored<Record<string, string>>(OWED, {})
      for (const [sessionID, dir] of Object.entries(owed)) if (dir === ledger) yield* background(afterTurn(sessionID))
    }

    return {
      isPass: (sessionID: string) => chat?.launched.has(sessionID) ?? false,
    }
  },
)

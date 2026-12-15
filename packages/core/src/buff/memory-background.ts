export * as BuffMemoryBackground from "./memory-background.js"

import type { Context } from "@opencode/plugin/effect/plugin"
import { Duration, Effect, Fiber, Option, Semaphore, Stream } from "effect"
import type { Scope } from "effect"
import { Bus } from "../bus.js"
import { ModelResolver } from "../model-resolver.js"
import { BuffBackgroundModel } from "./background-model.js"
import { Session } from "../session.js"
import { SessionEvent } from "../session/event.js"
import { BuffMemoryPassChat } from "./memory-pass-chat.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import { BuffMemoryPassRun } from "./memory-pass-run.js"
import { BuffMemoryPasses } from "./memory-passes.js"

/**
 * Фоновые проходы памяти в движке (#1137): роли-агенты и запуск после простоя чата (#1147).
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
const LAST = "memory-pass-last"
const TIDIED = "memory-pass-tidied"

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

    // Облачная машина называет свою подписку окружением (#1147): на компьютере её называет аккаунт Buff.
    const cloud = BuffBackgroundModel.fromEnv(process.env)
    if (cloud)
      yield* Effect.acquireRelease(
        Effect.sync(() => BuffBackgroundModel.register(cloud.providerID, cloud.source)),
        (remove) => Effect.sync(remove),
      )

    const sessions: Option.Option<BuffMemoryPassChat.Sessions> = yield* Effect.serviceOption(Session.Service)
    const bus = yield* Effect.serviceOption(Bus.Service)
    const resolver = yield* Effect.serviceOption(ModelResolver.Service)
    const fallback = () =>
      Option.isSome(resolver)
        ? resolver.value.resolve().pipe(
            Effect.map((resolved) => resolved?.ref),
            Effect.catchCause(() => Effect.succeed(undefined)),
          )
        : Effect.succeed(undefined)
    const chat = Option.isSome(sessions) ? BuffMemoryPassChat.make(sessions.value, fallback) : undefined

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
            tidied: {
              get: (dir) => stored<Record<string, string>>(TIDIED, {}).pipe(Effect.map((all) => all[dir])),
              set: (dir, print) => keep<Record<string, string>>(TIDIED, {}, (all) => ({ ...all, [dir]: print })),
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
    // Извлечение, а за ним, если пришло время, уборка. Каждый проход — своим волокном.
    const passes = (sessionID: string) =>
      Effect.gen(function* () {
        if (!run) return
        const done = yield* run.afterTurn(sessionID)
        if (!done.ran && (done.why === "subagent-chat" || done.why === "no-chat")) return
        yield* run.consolidate(sessionID)
      })
    // #1147: проходы тратят подписку человека — только её модели и только ниже потолка расхода окна.
    const paid = (sessionID: string) =>
      Effect.gen(function* () {
        if (!chat) return false
        const source = yield* chat.subscription(sessionID)
        const usedPct = source ? yield* Effect.promise(() => source.usedPct().catch(() => undefined)) : undefined
        const verdict = BuffMemoryPasses.billing({ settings: settings(), subscription: source !== undefined, usedPct })
        if (!verdict.run) yield* Effect.logDebug(`memory passes of ${sessionID} skipped: ${verdict.why}`)
        return verdict.run
      })
    // Запуски одного чата — по очереди: пришедший, пока идёт прежний, ждёт его, а не теряется.
    const queues = new Map<string, Semaphore.Semaphore>()
    const queue = (sessionID: string) => {
      const known = queues.get(sessionID)
      if (known) return known
      const made = Semaphore.makeUnsafe(1)
      queues.set(sessionID, made)
      return made
    }
    const fire = (sessionID: string) =>
      queue(sessionID).withPermit(
        Effect.gen(function* () {
          const current = settings()
          if (!run || !chat || (!current.extraction && !current.consolidation)) return
          // Чат субагента и чат самого прохода ведёт другой чат: их ход проходов не будит.
          if ((yield* chat.chat(sessionID))?.parentID !== undefined) return
          if (!(yield* paid(sessionID))) return
          // Промежуток отсчитывается от прохода, который дошёл до модели: пропуск без неё его не занимает.
          const before = chat.launches(sessionID)
          yield* passes(sessionID)
          if (chat.launches(sessionID) > before)
            yield* keep<Record<string, number>>(LAST, {}, (all) => ({ ...all, [sessionID]: Date.now() }))
        }),
      )
    // #1147: проходы чата ждут простоя — ход кончился, и столько-то минут человек ничего не делал, —
    // и идут не чаще раза в промежуток. Новый ход снимает ожидание, его конец ставит заново.
    const timers = new Map<string, Fiber.Fiber<void>>()
    const disarm = (sessionID: string) =>
      Effect.suspend(() => {
        const timer = timers.get(sessionID)
        timers.delete(sessionID)
        return timer ? Fiber.interrupt(timer).pipe(Effect.asVoid) : Effect.void
      })
    const arm = (sessionID: string) =>
      Effect.gen(function* () {
        yield* disarm(sessionID)
        const lastPass = (yield* stored<Record<string, number>>(LAST, {}))[sessionID]
        const now = Date.now()
        const at = BuffMemoryPasses.wakeAt({ settings: settings(), turnEnded: now, lastPass })
        const timer = yield* Effect.sleep(Duration.millis(Math.max(0, at - now))).pipe(
          // Начатый проход новым ходом не прерывается: его ожидание уже снято.
          Effect.andThen(Effect.sync(() => void timers.delete(sessionID))),
          Effect.andThen(background(fire(sessionID))),
          Effect.forkScoped,
        )
        timers.set(sessionID, timer)
      })
    if (run && Option.isSome(bus)) {
      yield* bus.value.subscribe([SessionEvent.Execution.Started, SessionEvent.Execution.Succeeded]).pipe(
        Stream.runForEach((event) =>
          event.type === SessionEvent.Execution.Started.type
            ? disarm(String(event.data.sessionID))
            : arm(String(event.data.sessionID)),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )
      // Проходы, прерванные остановкой движка, идут сейчас: курсор их чатов не сдвинут.
      const owed = yield* stored<Record<string, string>>(OWED, {})
      for (const [sessionID, dir] of Object.entries(owed)) if (dir === ledger) yield* background(fire(sessionID))
    }

    return {
      isPass: (sessionID: string) => chat?.launched.has(sessionID) ?? false,
    }
  },
)

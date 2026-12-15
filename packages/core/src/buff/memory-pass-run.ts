export * as BuffMemoryPassRun from "./memory-pass-run.js"

import { Effect } from "effect"
import type { BuffMemoryPassLedger } from "./memory-pass-ledger.js"
import { BuffMemoryPassOnce } from "./memory-pass-once.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import { BuffMemoryPassSeen } from "./memory-pass-seen.js"
import { BuffMemoryPassTidy } from "./memory-pass-tidy.js"
import { BuffMemoryPasses } from "./memory-passes.js"

/**
 * Фоновые проходы памяти в работе (#1137; когда им идти — memory-passes.ts, кто они —
 * memory-pass-roles.ts, что они видят — memory-pass-seen.ts). Проход — отдельный чат с ограниченной
 * ролью, порождённый тем чатом, чей ход его вызвал: человеку он следующий ход не задерживает,
 * расход считается обычным путём — как у субагента. Всё внешнее приходит через `Deps`.
 *   - извлечению предшествует короткий вопрос модели «есть ли что сохранять»; проход идёт на «да»;
 *   - на чат — один проход; на каталог памяти — один за раз;
 *   - курсор чата (последнее просмотренное сообщение) сдвигается, только когда отрезок просмотрен,
 *     и хранится между запусками: просмотренное не просматривается дважды; в окне последних
 *     сообщений оно видно, но только как контекст;
 *   - человек просил в чате не пользоваться памятью — вопрос или проход это сообщают, чат помечается
 *     (пометка хранится между запусками), и проходов в нём больше нет: просьба не теряется, даже
 *     когда уходит из окна;
 *   - проход, прерванный остановкой движка, остаётся «за чатом» и идёт после запуска — один раз;
 *   - отменённый или упавший проход записан в журнал и курсор не двигает;
 *   - уборка — один проход по обеим памятям (повтор между проектом и аккаунтом виден только так);
 *     срок у каждого каталога свой — по его журналу и его чатам, — и проход идёт, когда пришёл
 *     срок хотя бы одного; замок берётся на каждый каталог: два движка одну память вместе не убирают.
 */
export type Message = BuffMemoryPassSeen.Message

export interface Deps {
  readonly now: () => number
  readonly pid: number
  readonly settings: () => BuffMemoryPasses.Settings
  readonly memory: (sessionID: string) => Effect.Effect<"on" | "off" | "paused" | "read-only">
  /** Чат: есть ли и чей он (у чата субагента — `parentID`). */
  readonly chat: (sessionID: string) => Effect.Effect<{ readonly parentID?: string } | undefined>
  readonly messages: (sessionID: string) => Effect.Effect<readonly Message[]>
  readonly cursor: {
    readonly get: (sessionID: string) => Effect.Effect<string | undefined>
    readonly set: (sessionID: string, messageID: string) => Effect.Effect<void>
  }
  /** Чаты, за которыми остался проход: начат и не закончен. Хранится между запусками. */
  readonly owed: {
    readonly add: (sessionID: string) => Effect.Effect<void>
    readonly remove: (sessionID: string) => Effect.Effect<void>
  }
  /** Чаты, где человек просил не пользоваться памятью: проходов в них больше нет. Хранится между запусками. */
  readonly optedOut: {
    readonly get: (sessionID: string) => Effect.Effect<boolean>
    readonly set: (sessionID: string) => Effect.Effect<void>
  }
  /** Каталоги памяти: первый — где журнал с расходом проходов этого проекта. */
  readonly dirs: readonly string[]
  /** Каталог проекта: проходу он назван, чтобы сверять сказанное с файлами. */
  readonly directory: string
  /**
   * Что сейчас в памяти — обе памяти, проекта и аккаунта, записи с номерами: текст для прохода,
   * вышло ли чьё-то оглавление за предел, сколько записей всего и каталоги, которые сюда вошли.
   */
  readonly index: () => Effect.Effect<{
    readonly text: string
    readonly over: boolean
    readonly memories: number
    readonly dirs: readonly string[]
  }>
  /** Чаты, где были ходы с прошлой уборки каталога: у каждого каталога памяти свой счёт. */
  readonly chatsSince: {
    readonly get: (dir: string) => Effect.Effect<readonly string[]>
    readonly add: (sessionID: string) => Effect.Effect<void>
    readonly reset: (dirs: readonly string[]) => Effect.Effect<void>
  }
  /** Отпечаток каталога памяти после прошлой уборки (#1147): не изменился — убирать нечего. Хранится между запусками. */
  readonly tidied: {
    readonly get: (dir: string) => Effect.Effect<string | undefined>
    readonly set: (dir: string, print: string) => Effect.Effect<void>
  }
  /** Завести чат роли и дать ему задание; ответ — его номер. */
  readonly launch: (input: {
    readonly role: BuffMemoryPassRoles.Role
    readonly parent: string
    readonly prompt: string
  }) => Effect.Effect<string>
  /** Дождаться конца: удался ли, сколько токенов стоил и чем ответил. */
  readonly wait: (child: string) => Effect.Effect<{
    readonly ok: boolean
    readonly tokens: BuffMemoryPassLedger.Tokens
    readonly text: string
  }>
  readonly interrupt: (child: string) => Effect.Effect<void>
  /** Строка для журнала движка. */
  readonly log?: (line: string) => Effect.Effect<void>
}

const MEMORY_TOOLS = new Set(["memory_save", "memory_update", "memory_forget"])
export type Result = { readonly ran: true } | { readonly ran: false; readonly why: string }

export function make(deps: Deps) {
  /** Идущие проходы: чат → занят. */
  const active = new Set<string>()
  const { pass, cancel } = BuffMemoryPassOnce.make(deps)
  const today = () => new Date(deps.now()).toISOString().slice(0, 10)

  const guarded = (key: string, run: Effect.Effect<Result>) =>
    Effect.suspend(() => {
      if (active.has(key)) return Effect.succeed<Result>({ ran: false, why: "already-running" })
      active.add(key)
      return run.pipe(Effect.ensuring(Effect.sync(() => void active.delete(key))))
    })

  /** После завершённого хода чата: извлечение, если есть что смотреть и ничто не запрещает. */
  const afterTurn = (sessionID: string): Effect.Effect<Result> =>
    guarded(
      sessionID,
      Effect.gen(function* (): Effect.fn.Return<Result> {
        const chat = yield* deps.chat(sessionID)
        if (!chat) return { ran: false, why: "no-chat" }
        const all = yield* deps.messages(sessionID)
        const from = yield* deps.cursor.get(sessionID)
        const at = from === undefined ? -1 : all.findIndex((message) => message.id === from)
        const fresh = all.slice(at + 1)
        const settings = deps.settings()
        const verdict = BuffMemoryPasses.extract({
          settings,
          memory: yield* deps.memory(sessionID),
          subagent: chat.parentID !== undefined,
          savedByModel: fresh.some((message) => message.tools.some((tool) => MEMORY_TOOLS.has(tool))),
          newMessages: fresh.length,
          userText: fresh.some((message) => message.role === "user" && message.text.trim() !== ""),
          optedOut: yield* deps.optedOut.get(sessionID),
          running: false,
        })
        const last = fresh.at(-1)
        if (!verdict.run) {
          // Модель сохранила сама — отрезок просмотрен.
          if (verdict.why === "saved-in-turn" && last) yield* deps.cursor.set(sessionID, last.id)
          return { ran: false, why: verdict.why }
        }
        yield* deps.owed.add(sessionID)
        yield* deps.chatsSince.add(sessionID)
        const excerpt = BuffMemoryPassSeen.excerpt(all, at + 1, {
          messages: settings.extractionMessages,
          chars: settings.extractionMaxChars,
        })
        const index = (yield* deps.index()).text
        const done = yield* pass(
          "extraction",
          sessionID,
          BuffMemoryPassRoles.extractionTask({
            date: today(),
            directory: deps.directory,
            index,
            excerpt,
            steps: settings.extractionMaxSteps,
          }),
          settings.extractionGate ? BuffMemoryPassRoles.gateTask({ index, excerpt }) : undefined,
        )
        const outcome = done.outcome
        if (done.optedOut) yield* deps.optedOut.set(sessionID)
        // Прерванный остановкой движка проход остаётся за чатом: после запуска он пойдёт снова.
        if (outcome !== "interrupted") yield* deps.owed.remove(sessionID)
        const reviewed = outcome === "done" || outcome === "no-write"
        if (reviewed && last) yield* deps.cursor.set(sessionID, last.id)
        return outcome === "done" ? { ran: true } : { ran: false, why: outcome }
      }),
    )

  const consolidate = BuffMemoryPassTidy.make(deps, { pass, guarded, today })

  return {
    afterTurn,
    consolidate,
    /** Чаты, для которых сейчас идёт проход. */
    running: () => [...active].filter((key) => !key.startsWith("consolidation:")),
    /** Остановить проход чата; не шёл — false. */
    cancel,
  }
}

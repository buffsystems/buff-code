export * as BuffMemoryToolCall from "./memory-tool-call.js"

import { Effect } from "effect"
import { ToolFailure } from "@opencode/ai"
import { BuffMemoryState } from "./memory-state.js"
import { BuffMemoryText } from "./memory-text.js"
import { BuffMemoryTool } from "./memory-tool.js"

/**
 * Вызов инструмента памяти (#969, #1137; сами инструменты — memory-tools.ts): с какой памятью он
 * работает — общей или своей памятью агента, — что отвечает на паузе и когда писать нельзя, и какую
 * запись оставляет в ленте.
 */
export interface Options {
  readonly dirs: BuffMemoryTool.Dirs
  /** Оглавление этой памяти сейчас идёт модели (не выключено). */
  readonly shown: (index: string) => boolean
  /** После записи: перечитать оглавления и сказать о перемене открытым чатам и клиентам. */
  readonly changed: Effect.Effect<void>
  /** Что сказать модели об оглавлении этой памяти после записи: за пределом, близко к нему — или пусто. */
  readonly advice: (scope: BuffMemoryTool.Change["scope"]) => string
  /** Приостановлена ли память в этом чате (им самим или чатом, который его породил). */
  readonly paused?: (sessionID: string) => Effect.Effect<boolean>
  /**
   * Своя память агента этого чата (#1137): его каталог вместо памяти человека и проекта. Нет её —
   * ничего: инструменты работают с общей памятью.
   */
  readonly own?: (context: { readonly sessionID: string; readonly agent: string }) => Effect.Effect<Own | undefined>
}

/** Своя память агента: её каталог, как её назвать модели и чья она. */
export interface Own {
  readonly dirs: BuffMemoryTool.Dirs
  readonly label: string
  readonly agent: string
}

// С какой памятью работает вызов: своей памятью агента, если она у него есть, иначе с общей.
export const bound = (options: Options, context: { readonly sessionID: unknown; readonly agent?: unknown }) =>
  Effect.gen(function* () {
    const own = yield* options.own?.({ sessionID: String(context.sessionID), agent: String(context.agent ?? "") }) ??
      Effect.succeed(undefined)
    const sessionID = String(context.sessionID)
    if (!own) return { ...options, sessionID, label: undefined, agent: undefined }
    return {
      ...options,
      sessionID,
      dirs: own.dirs,
      label: own.label,
      agent: own.agent,
      shown: () => true,
      advice: () => "",
      changed: Effect.void,
    }
  })
export type Bound = Effect.Success<ReturnType<typeof bound>>
// Память в словах для модели: у агента со своей памятью — она, а не «аккаунт».
export const named = <A extends { readonly scope: string }>(at: Pick<Bound, "label">, value: A): A =>
  at.label ? { ...value, scope: at.label } : value

/** Память выключена — её инструментов у модели нет: правила «запрещён целиком» для списка инструментов хода. */
export const hidden = (off: boolean) =>
  off ? Object.values(BuffMemoryTool.TOOLS).map((action) => ({ action, resource: "*", effect: "deny" as const })) : []

/**
 * Правила памяти получает агент, который может в неё писать, и только пока память включена:
 * без памяти о ней нет ни слова, а помощнику, который лишь читает, хватает подписи над оглавлением.
 */
export const ruled = (off: boolean, tools: Readonly<Record<string, unknown>>) =>
  !off && Object.hasOwn(tools, BuffMemoryTool.TOOLS.save)

export const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new ToolFailure({ message: cause instanceof Error ? cause.message : String(cause) }),
  })

/**
 * Что ответить вместо записи, когда в каталог памяти нельзя писать: память «только чтение».
 * Любая другая ошибка — как есть.
 */
export const writeFailure = (dirs: BuffMemoryTool.Dirs, cause: unknown, label?: string) => {
  if (!BuffMemoryState.readOnly(cause)) return cause instanceof Error ? cause.message : String(cause)
  const file = String((cause as { path?: unknown }).path ?? "")
  const scope = dirs.project && file.startsWith(dirs.project) ? "project" : "account"
  return BuffMemoryText.readOnly(label ?? scope, dirs[scope] ?? dirs.account)
}

export const write = <A>(at: Pick<Bound, "dirs" | "label">, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new ToolFailure({ message: writeFailure(at.dirs, cause, at.label) }),
  })

// Приостановленная память не читается и не пишется: инструмент отвечает отказом, не трогая её.
export const unlessPaused = <A, E>(options: Pick<Options, "paused">, sessionID: unknown, run: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    if (options.paused && (yield* options.paused(String(sessionID))))
      return yield* new ToolFailure({ message: BuffMemoryText.paused.tool })
    return yield* run
  })

/** Номер и время новой записи. */
export const made = (chat?: string) => ({
  id: `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  at: new Date().toISOString(),
  ...(chat ? { chat } : {}),
})

// Запись сделана в любом случае; об оглавлении за пределом модели сказано в том же ответе.
export const done = (
  at: Pick<Options, "advice"> & { readonly sessionID?: string; readonly agent?: string | undefined },
  record: BuffMemoryTool.Change,
  content: string,
) => {
  const advice = record.action === "known" ? "" : at.advice(record.scope)
  return {
    output: { id: record.id, scope: record.scope, name: record.name },
    content: advice ? `${content}\n\n${advice}` : content,
    // Запись в памяти агента клиенту названа: общая память её не знает.
    metadata: { memory: { ...record, ...(at.agent ? { agent: at.agent } : {}) } },
  }
}

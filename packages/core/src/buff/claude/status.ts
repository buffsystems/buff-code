export * as ClaudeStatus from "./status.js"

import { stopTree } from "@opencode/util/launch"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { Effect, Option, Schema } from "effect"
import { ClaudeCli } from "./cli.js"
import type { ClaudeProtocol } from "./protocol.js"

/**
 * Состояние Claude Code для клиентов (#1174): из того, что `claude` сам говорит о входе
 * (`auth status`), о лимитах плана (`get_usage`) и о запущенных сессиях (`agents --json`).
 */

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

/** Имя окна Claude Code — идентификатором окна Buff: `five_hour` → `5h`, `seven_day` → `week`, `seven_day_opus` → `week:opus`. */
export function windowID(name: string): string {
  if (name === "five_hour") return "5h"
  if (name === "seven_day") return "week"
  return name.startsWith("seven_day_") ? `week:${name.slice("seven_day_".length)}` : name
}

/** Окна лимитов плана; окна, которого у плана нет (на части планов нет пятичасового), в ответе нет. */
export function windows(usage: ClaudeProtocol.UsageReport | undefined): BuffClaudeCode.Window[] {
  return Object.entries(usage?.rate_limits ?? {}).flatMap(([name, value]) => {
    const limit = record(value)
    if (!limit || typeof limit.utilization !== "number") return []
    return [
      {
        id: windowID(name),
        usedPct: Math.round(limit.utilization),
        resetAt: typeof limit.resets_at === "string" ? limit.resets_at : null,
      },
    ]
  })
}

/**
 * Что о входе и лимитах сказал последний ход — свежее любого опроса: `claude` называет срок входа
 * с итогом хода и расход окна с каждым ответом модели.
 */
export const observed: { expires?: number; windows: Map<string, BuffClaudeCode.Window> } = { windows: new Map() }

/** Расход окна из события хода: доля 0..1 и время обновления в секундах. */
export function observe(name: string, used: number, resets: number | undefined) {
  const id = windowID(name)
  observed.windows.set(id, {
    id,
    usedPct: Math.round(used * 100),
    resetAt: resets ? new Date(resets * 1000).toISOString() : (observed.windows.get(id)?.resetAt ?? null),
  })
}

/** Окна опроса, поверх которых — то, что назвал ход после него. */
export function merged(asked: ReadonlyArray<BuffClaudeCode.Window>): BuffClaudeCode.Window[] {
  const ids = [...new Set([...asked.map((window) => window.id), ...observed.windows.keys()])]
  return ids.flatMap((id) => observed.windows.get(id) ?? asked.find((window) => window.id === id) ?? [])
}

export function compose(input: {
  readonly login: ClaudeCli.Login
  readonly inquiry?: ClaudeCli.Inquiry
  readonly env: Record<string, string | undefined>
}): BuffClaudeCode.Status {
  const apiKey = Boolean(input.env.ANTHROPIC_API_KEY || input.env.ANTHROPIC_AUTH_TOKEN)
  if (input.login.state !== "signed-in") return { state: input.login.state, windows: [], apiKey }
  const expires = observed.expires ?? input.login.expires
  const plan = input.login.subscription ?? input.inquiry?.usage?.subscription_type ?? undefined
  const version = input.inquiry?.initialized?.claude_code_version
  return {
    state: "signed-in",
    method: input.login.method,
    ...(plan ? { plan } : {}),
    ...(version ? { version } : {}),
    ...(expires ? { expires: new Date(expires).toISOString() } : {}),
    windows: merged(windows(input.inquiry?.usage)),
    apiKey,
  }
}

export interface Asked {
  readonly at: number
  readonly login: ClaudeCli.Login
  readonly inquiry: ClaudeCli.Inquiry
}

let asked: Asked | undefined
let asking: Promise<Asked> | undefined

/**
 * Спросить `claude` о входе, моделях и лимитах — не чаще, чем раз в `maxAge` мс, и одним опросом
 * на всех, кто спросил одновременно (каталогов моделей столько, сколько открыто папок).
 */
export const ask = (maxAge: number) =>
  Effect.promise(() => {
    if (asked && Date.now() - asked.at < maxAge) return Promise.resolve(asked)
    asking ??= Effect.runPromise(
      Effect.gen(function* () {
        const login = yield* ClaudeCli.status()
        const inquiry = login.state === "missing" ? {} : yield* ClaudeCli.inquire()
        return (asked = { at: Date.now(), login, inquiry })
      }),
    ).finally(() => {
      asking = undefined
    })
    return asking
  })

/** Остановить сессию Claude Code, запущенную не из Buff Code: только ту, что есть в его же списке. */
export const stop = Effect.fn("ClaudeStatus.stop")(function* (pid: number) {
  const listed = running(yield* ClaudeCli.agents(), ClaudeCli.own)
  if (!listed.some((item) => item.pid === pid)) return false
  return yield* Effect.sync(() => {
    try {
      // На Windows сигналов нет: процесс снимают вместе с тем, что он запустил (серверы MCP,
      // команды), иначе они остались бы работать без него.
      stopTree({ pid, kill: () => process.kill(pid, "SIGTERM") })
      return true
    } catch {
      return false
    }
  })
})

const Agents = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      pid: Schema.Number,
      cwd: Schema.optional(Schema.String),
      sessionId: Schema.optional(Schema.String),
      name: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
      startedAt: Schema.optional(Schema.Number),
    }),
  ),
)
const decodeAgents = Schema.decodeUnknownOption(Agents)

/** Сессии из ответа `claude agents --json`, кроме тех, что ведёт сам Buff Code (`own`). */
export function running(text: string, own: ReadonlySet<number>): BuffClaudeCode.Running[] {
  return Option.getOrElse(decodeAgents(text.trim()), () => []).flatMap((item) =>
    own.has(item.pid) || !item.sessionId
      ? []
      : [
          {
            pid: item.pid,
            session: item.sessionId,
            directory: item.cwd ?? "",
            ...(item.name ? { name: item.name } : {}),
            busy: item.status === "busy",
            ...(item.startedAt ? { started: item.startedAt } : {}),
          },
        ],
  )
}

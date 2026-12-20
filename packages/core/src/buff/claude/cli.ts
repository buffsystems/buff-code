// Buff (#1174): установленный у человека Claude Code — программой, которую запускает Buff Code.
//
// Запускается только то, что человек поставил сам, как есть; вход — его собственный, сделанный
// средствами `claude`. Buff Code не читает и не хранит его токены и ничего не меняет в окружении
// запуска: чем `claude` авторизован (подпиской или ключом), тем и работает.
export * as ClaudeCli from "./cli.js"

import { existsSync } from "node:fs"
import os from "node:os"
import { createInterface } from "node:readline"
import { Effect, Option, Schema } from "effect"
import { start, stopTree } from "@opencode/util/launch"
import { which } from "../../util/which.js"
import { ClaudeLocate } from "./locate.js"
import { ClaudeProtocol } from "./protocol.js"
import { BuffEnv } from "@opencode/schema/buff-env"

/**
 * Путь к `claude`; `undefined` — Claude Code не установлен. `BUFF_CLAUDE_BIN` называет программу
 * явно (тесты, нестандартная установка): тогда её нигде не ищут, а нет файла — значит, не
 * установлен. Иначе — PATH, потом места обычной установки на этой системе (`ClaudeLocate`).
 */
/**
 * Окружение Claude Code (#1176): это программа человека, и её команды он видит. Апстримные
 * OPENCODE_* — двойники BUFF_X и служебные переменные Buff Code — ей не передаются.
 */
export const environment = (host: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => BuffEnv.child(host)

export const binary = () =>
  ClaudeLocate.locate({
    platform: process.platform,
    env: process.env,
    home: os.homedir(),
    exists: existsSync,
    which: (name) => which(name),
  })

const AuthStatus = Schema.fromJsonString(
  Schema.Struct({
    loggedIn: Schema.optional(Schema.Boolean),
    authMethod: Schema.optional(Schema.String),
    subscriptionType: Schema.optional(Schema.NullOr(Schema.String)),
    loginExpiresAt: Schema.optional(Schema.NullOr(Schema.String)),
  }),
)
const decodeStatus = Schema.decodeUnknownOption(AuthStatus)

export type Login =
  /** Claude Code не установлен. */
  | { readonly state: "missing" }
  /** Установлен, вход не выполнен. */
  | { readonly state: "signed-out" }
  | {
      readonly state: "signed-in"
      /** `claude.ai` — подписка; `api_key`, `oauth_token`, … — иначе. */
      readonly method: string
      readonly subscription?: string
      /** Когда вход истечёт, мс. */
      readonly expires?: number
    }

/** Что `claude auth status` говорит о входе: код 0 — вход есть, 1 — нет; JSON печатается в обоих случаях. */
export function login(text: string, code: number | null): Login {
  const status = Option.getOrUndefined(decodeStatus(text.trim()))
  if (!status?.loggedIn || code !== 0) return { state: "signed-out" }
  const expires = status.loginExpiresAt ? Date.parse(status.loginExpiresAt) : NaN
  return {
    state: "signed-in",
    method: status.authMethod ?? "unknown",
    ...(status.subscriptionType ? { subscription: status.subscriptionType } : {}),
    ...(Number.isFinite(expires) ? { expires } : {}),
  }
}

/** Спросить `claude`, выполнен ли вход. Сеть не нужна, модель не вызывается. */
export const status = Effect.fn("ClaudeCli.status")(function* () {
  const bin = binary()
  if (!bin) return { state: "missing" } satisfies Login
  const result = yield* run(bin, ["auth", "status"], 15_000)
  return login(result.stdout, result.code)
})

const run = (bin: string, args: string[], timeout: number) =>
  Effect.callback<{ stdout: string; code: number | null }>((resume) => {
    const child = start(bin, args, { env: environment() })
    child.stdin.end()
    child.stderr.resume()
    const chunks: Buffer[] = []
    const timer = setTimeout(() => stopTree(child), timeout)
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.on("error", () => resume(Effect.succeed({ stdout: "", code: null })))
    child.on("close", (code) => {
      clearTimeout(timer)
      resume(Effect.succeed({ stdout: Buffer.concat(chunks).toString("utf8"), code }))
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      stopTree(child)
    })
  })

export interface Inquiry {
  readonly initialized?: ClaudeProtocol.Initialized
  readonly usage?: ClaudeProtocol.UsageReport
}

const decodeInitialized = Schema.decodeUnknownOption(ClaudeProtocol.Initialized)
const decodeUsage = Schema.decodeUnknownOption(ClaudeProtocol.UsageReport)

/**
 * Спросить `claude`, какие модели он даёт и сколько лимита подписки израсходовано. Процесс
 * поднимается на два управляющих запроса и гасится: к модели запрос не уходит, лимит не тратится.
 */
export const inquire = (timeout = 20_000) =>
  Effect.callback<Inquiry>((resume) => {
    const bin = binary()
    if (!bin) return resume(Effect.succeed({}))
    const found: { initialized?: ClaudeProtocol.Initialized; usage?: ClaudeProtocol.UsageReport } = {}
    const proc = open(
      bin,
      { cwd: os.tmpdir(), bare: true },
      {
        line: (line) => {
          const item = ClaudeProtocol.decode(line)
          if (item?.type !== "control_response") return
          if (item.response.request_id === "models")
            found.initialized = Option.getOrUndefined(decodeInitialized(item.response.response))
          if (item.response.request_id !== "usage") return
          found.usage = Option.getOrUndefined(decodeUsage(item.response.response))
          proc.end()
        },
        exit: () => {
          clearTimeout(timer)
          resume(Effect.succeed(found))
        },
      },
    )
    const timer = setTimeout(() => proc.kill(), timeout)
    proc.write(ClaudeProtocol.control("models", { subtype: "initialize" }))
    proc.write(ClaudeProtocol.control("usage", { subtype: "get_usage" }))
    return Effect.sync(() => {
      clearTimeout(timer)
      proc.kill()
    })
  })

export interface Options {
  readonly cwd: string
  readonly model?: string
  readonly effort?: string
  /** Продолжить сессию Claude Code: с её конца или с сообщения `at`; `fork` — ответвлением, не трогая исходную. */
  readonly resume?: { readonly session: string; readonly at?: string; readonly fork?: boolean }
  /** Серверы наших инструментов, которые Claude Code зовёт по этому же каналу. */
  readonly bridges?: ReadonlyArray<string>
  /** Только канал, без хода: спросить о моделях и лимитах. */
  readonly bare?: boolean
  /** Субагенты пишут в поток и свой текст — для их чатов. */
  readonly subagentText?: boolean
}

/**
 * Инструменты, о которых у Buff Code есть свои правила. Claude Code сам пропускает то, что считает
 * безопасным (команду только на чтение, файл внутри папки) — и правило чата «спрашивать о каждой
 * команде» молча не действовало бы. С этим списком он спрашивает о каждом вызове, а решает Buff Code.
 */
const ASKED = ["Bash", "Read", "Edit", "Write", "NotebookEdit", "Glob", "Grep", "WebFetch", "WebSearch"]

export function args(options: Options): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    ...(options.bare
      ? []
      : [
          "--include-partial-messages",
          // Разрешения спрашивает Buff Code — своими окнами и по своим правилам.
          "--permission-prompt-tool",
          "stdio",
          "--settings",
          JSON.stringify({ permissions: { ask: ASKED } }),
        ]),
    ...(options.model ? ["--model", options.model] : []),
    ...(options.effort ? ["--effort", options.effort] : []),
    ...(options.resume ? ["--resume", options.resume.session] : []),
    ...(options.resume?.at ? ["--resume-session-at", options.resume.at] : []),
    ...(options.resume?.fork ? ["--fork-session"] : []),
    ...(options.subagentText ? ["--forward-subagent-text"] : []),
    ...(options.bridges?.length
      ? [
          "--mcp-config",
          JSON.stringify({
            mcpServers: Object.fromEntries(options.bridges.map((name) => [name, { type: "sdk", name }])),
          }),
        ]
      : []),
  ]
}

/** Процессы `claude`, которые запустил сам Buff Code: в списке «запущено на компьютере» им не место. */
export const own = new Set<number>()

/** Сессии Claude Code, идущие на компьютере, — как их называет сам `claude agents --json`. */
export const agents = Effect.fn("ClaudeCli.agents")(function* () {
  const bin = binary()
  if (!bin) return ""
  return (yield* run(bin, ["agents", "--json"], 15_000)).stdout
})

export interface Process {
  readonly write: (line: string) => void
  /** Закрыть ввод: `claude` доделывает начатое и выходит сам. */
  readonly end: () => void
  readonly kill: () => void
  readonly pid: number | undefined
}

/**
 * Запустить `claude` на разговор. Строки вывода и выход отдаются обработчикам; хвост stderr
 * (последние строки) приходит с выходом — в нём причина, когда `claude` не стартовал.
 */
export function open(
  bin: string,
  options: Options,
  handlers: { readonly line: (line: string) => void; readonly exit: (code: number | null, stderr: string) => void },
): Process {
  const child = start(bin, args(options), { cwd: options.cwd, env: environment() })
  if (child.pid) own.add(child.pid)
  const stderr: string[] = []
  createInterface({ input: child.stdout }).on("line", handlers.line)
  createInterface({ input: child.stderr }).on("line", (line) => {
    stderr.push(line)
    if (stderr.length > 20) stderr.shift()
  })
  let exited = false
  const exit = (code: number | null) => {
    if (exited) return
    exited = true
    if (child.pid) own.delete(child.pid)
    handlers.exit(code, stderr.join("\n"))
  }
  child.on("error", () => exit(null))
  child.on("close", exit)
  // Запись в уже вышедший процесс — не ошибка Buff Code: о выходе скажет `exit`.
  child.stdin.on("error", () => undefined)
  return {
    write: (line) => {
      if (!exited && child.stdin.writable) child.stdin.write(`${line}\n`)
    },
    end: () => child.stdin.end(),
    kill: () => stopTree(child),
    pid: child.pid,
  }
}

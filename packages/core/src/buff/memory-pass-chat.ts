export * as BuffMemoryPassChat from "./memory-pass-chat.js"

import { access, constants } from "node:fs/promises"
import path from "node:path"
import { TokenUsage } from "@opencode/schema/token-usage"
import { Effect } from "effect"
import type { Schema } from "effect"
import type { Model } from "@opencode/schema/model"
import type { Permission } from "@opencode/schema/permission"
import { Agent } from "../agent.js"
import { SessionSchema } from "../session/schema.js"
import { BuffLocale } from "./locale.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import type { BuffMemoryPassRun } from "./memory-pass-run.js"

/**
 * Чат фонового прохода памяти в движке (#1137): проход — чат, порождённый тем, чей ход его вызвал.
 * В списках чатов его нет, а запросы к модели идут обычным путём чата — с его номером и номером
 * породившего, поэтому на облачной машине расход списывается как у любого субагента. Модель — та
 * же, что у чата. Права роли повторены в самом чате прохода.
 */

// Что проходам нужно от чатов движка — узко, чтобы типы этого файла не зависели от всего Session.
export interface Sessions {
  readonly get: (id: SessionSchema.ID) => Effect.Effect<
    {
      readonly parentID?: unknown
      readonly model?: Model.Ref | undefined
      readonly tokens: TokenUsage.Info
      readonly outcome?: string | undefined
    },
    unknown
  >
  readonly create: (input: {
    readonly parentID: SessionSchema.ID
    readonly title: string
    readonly agent: Agent.ID
    readonly model?: Model.Ref
    readonly permissions: Permission.Ruleset
    readonly metadata: { readonly [key: string]: Schema.Json }
  }) => Effect.Effect<{ readonly id: SessionSchema.ID }, unknown>
  readonly prompt: (input: {
    readonly sessionID: SessionSchema.ID
    readonly text: string
  }) => Effect.Effect<unknown, unknown>
  readonly wait: (id: SessionSchema.ID) => Effect.Effect<void, unknown>
  readonly context: (id: SessionSchema.ID) => Effect.Effect<readonly unknown[], unknown>
  readonly interrupt: (id: SessionSchema.ID) => Effect.Effect<boolean>
}

/** Каталог (или ближайший существующий над ним) даёт писать; нет — память «только чтение». */
export const writable = async (dir: string): Promise<boolean> => {
  for (let at = dir; ; at = path.dirname(at)) {
    const ok = await access(at, constants.W_OK).then(
      () => true,
      (cause: { code?: string }) => (cause.code === "ENOENT" ? undefined : false),
    )
    if (ok !== undefined) return ok
    if (path.dirname(at) === at) return false
  }
}

// Сообщение чата, как его видит проход: кто сказал, что, и какие инструменты вызвал ответ.
const seen = (message: { type: string } & Record<string, unknown>): BuffMemoryPassRun.Message[] => {
  if (message.type === "user")
    return [{ id: String(message.id), role: "user", text: String(message.text ?? ""), tools: [] }]
  if (message.type !== "assistant") return []
  const content = (message.content ?? []) as readonly { type: string; text?: string; name?: string }[]
  return [
    {
      id: String(message.id),
      role: "assistant",
      text: content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n"),
      tools: content.flatMap((part) => (part.type === "tool" && part.name ? [part.name] : [])),
    },
  ]
}

const title = (role: BuffMemoryPassRoles.Role) =>
  role === "consolidation" ? BuffLocale.t("Memory: tidying up") : BuffLocale.t("Memory: review of the chat")

/** Та часть `BuffMemoryPassRun.Deps`, что работает с чатами движка. */
export function make(sessions: Sessions) {
  const id = SessionSchema.ID.make
  const messages = (sessionID: string) =>
    sessions.context(id(sessionID)).pipe(
      Effect.map((all) => all.flatMap((message) => seen(message as never))),
      Effect.catchCause(() => Effect.succeed([] as BuffMemoryPassRun.Message[])),
    )
  /** Чаты проходов, заведённые этим движком: по ним узнаются их вызовы. */
  const launched = new Set<string>()
  return {
    launched,
    chat: (sessionID: string) =>
      sessions.get(id(sessionID)).pipe(
        Effect.map((session) => (session.parentID ? { parentID: String(session.parentID) } : {})),
        Effect.catchCause(() => Effect.succeed(undefined)),
      ),
    messages,
    launch: (input: Parameters<BuffMemoryPassRun.Deps["launch"]>[0]) =>
      Effect.gen(function* () {
        const parentID = id(input.parent)
        const parent = yield* sessions.get(parentID)
        const child = yield* sessions.create({
          parentID,
          title: title(input.role),
          agent: Agent.ID.make(BuffMemoryPassRoles.AGENTS[input.role]),
          ...(parent.model ? { model: parent.model } : {}),
          permissions: [...BuffMemoryPassRoles.rulesOf(input.role)],
          metadata: { [BuffMemoryPassRoles.MARK]: { kind: input.role } },
        })
        launched.add(String(child.id))
        yield* sessions.prompt({ sessionID: child.id, text: input.prompt })
        return String(child.id)
      }).pipe(Effect.orDie),
    wait: (child: string) =>
      Effect.gen(function* () {
        yield* sessions.wait(id(child))
        const done = yield* sessions.get(id(child))
        const used = done.tokens
        return {
          ok: done.outcome === "succeeded",
          tokens: {
            input: used.input,
            output: used.output + used.reasoning,
            cache: used.cache.read + used.cache.write,
            total: TokenUsage.total(used),
          },
          text: (yield* messages(child)).findLast((message) => message.role === "assistant")?.text ?? "",
        }
      }).pipe(Effect.orDie),
    interrupt: (child: string) => sessions.interrupt(id(child)).pipe(Effect.asVoid),
  }
}

export * as BuffMemoryPassChat from "./memory-pass-chat.js"

import { access, constants } from "node:fs/promises"
import path from "node:path"
import { TokenUsage } from "@opencode/schema/token-usage"
import { Effect } from "effect"
import type { Schema } from "effect"
import type { Model } from "@opencode/schema/model"
import type { Permission } from "@opencode/schema/permission"
import { Agent } from "../agent.js"
import { BuffBackgroundModel } from "./background-model.js"
import { SessionSchema } from "../session/schema.js"
import { BuffLocale } from "./locale.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import type { BuffMemoryPassRun } from "./memory-pass-run.js"

/**
 * Чат фонового прохода памяти в движке (#1137): проход — чат, порождённый тем, чей ход его вызвал.
 * В списках чатов его нет, а запросы к модели идут обычным путём чата — с его номером и номером
 * породившего, поэтому на облачной машине расход списывается как у любого субагента. Модель — та, что
 * подписка называет для фоновой работы (#1147: BuffBackgroundModel), иначе та же, что у чата. Права
 * роли повторены в самом чате прохода.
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

/**
 * Та часть `BuffMemoryPassRun.Deps`, что работает с чатами движка. `fallback` — модель по умолчанию:
 * на ней идёт ход чата, которому своя модель не выбрана.
 */
export function make(
  sessions: Sessions,
  fallback: () => Effect.Effect<Model.Ref | undefined> = () => Effect.succeed(undefined),
) {
  const id = SessionSchema.ID.make
  // Модель, на которой идёт чат: своя, а нет её — по умолчанию, как у хода (#1147).
  const modelOf = (session: { readonly model?: Model.Ref | undefined }) =>
    session.model ? Effect.succeed(session.model) : fallback().pipe(Effect.catchCause(() => Effect.succeed(undefined)))
  const messages = (sessionID: string) =>
    sessions.context(id(sessionID)).pipe(
      Effect.map((all) => all.flatMap((message) => seen(message as never))),
      Effect.catchCause(() => Effect.succeed([] as BuffMemoryPassRun.Message[])),
    )
  /** Чаты проходов, заведённые этим движком: по ним узнаются их вызовы. */
  const launched = new Set<string>()
  /** Сколько проходов этот движок запустил за каждый чат: по нему видно, дошёл ли запуск до модели. */
  const launches = new Map<string, number>()
  return {
    launched,
    launches: (sessionID: string) => launches.get(sessionID) ?? 0,
    chat: (sessionID: string) =>
      sessions.get(id(sessionID)).pipe(
        Effect.map((session) => (session.parentID ? { parentID: String(session.parentID) } : {})),
        Effect.catchCause(() => Effect.succeed(undefined)),
      ),
    messages,
    /** Подписка, на которой идёт чат (#1147): у её провайдера есть источник фоновой работы. */
    subscription: (sessionID: string) =>
      sessions.get(id(sessionID)).pipe(
        Effect.flatMap(modelOf),
        Effect.map((model) => (model ? BuffBackgroundModel.get(model.providerID) : undefined)),
        Effect.catchCause(() => Effect.succeed(undefined)),
      ),
    launch: (input: Parameters<BuffMemoryPassRun.Deps["launch"]>[0]) =>
      Effect.gen(function* () {
        const parentID = id(input.parent)
        const parent = yield* sessions.get(parentID)
        const own = yield* modelOf(parent)
        const model = (own && BuffBackgroundModel.get(own.providerID)?.model()) ?? parent.model
        const child = yield* sessions.create({
          parentID,
          title: title(input.role),
          agent: Agent.ID.make(BuffMemoryPassRoles.AGENTS[input.role]),
          ...(model ? { model } : {}),
          permissions: [...BuffMemoryPassRoles.rulesOf(input.role)],
          metadata: { [BuffMemoryPassRoles.MARK]: { kind: input.role } },
        })
        launched.add(String(child.id))
        launches.set(input.parent, (launches.get(input.parent) ?? 0) + 1)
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

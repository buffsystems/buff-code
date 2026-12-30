// Buff (#1174): шаг чата, который ведёт Claude Code, — глазами цикла хода Buff Code.
//
// Цикл получает ответ модели потоком событий и результат каждого вызова инструмента, как от любой
// модели; разница в том, что инструменты исполняет Claude Code. Здесь его встречные запросы
// становятся делами Buff Code: разрешение — правилами и окном разрешений чата, вопрос человеку —
// окном вопросов, вызов нашего инструмента — исполнением через реестр инструментов чата.
export * as ClaudeTurn from "./turn.js"

import { readFile } from "node:fs/promises"
import type { AIError, LLMEvent, ToolCall } from "@opencode/ai"
import type { Agent } from "@opencode/schema/agent"
import { Tool } from "@opencode/schema/tool"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Cause, Context, Effect, Layer, Result, type Stream } from "effect"
import { Mcp } from "../../mcp/index.js"
import { Permission } from "../../permission.js"
import type { SessionContext } from "../../session/context.js"
import { SessionMessage } from "../../session/message.js"
import type { Tool as CoreTool } from "../../tool.js"
import { QuestionTool } from "../../tool/plugin/question.js"
import type { ClaudeBridge } from "./bridge.js"
import { ClaudeEngine } from "./engine.js"
import { ClaudeHistory } from "./history.js"
import { ClaudePermission } from "./permission.js"
import { ClaudeProtocol } from "./protocol.js"
import { ClaudeTranslate } from "./translate.js"

export interface Engine {
  readonly stream: Stream.Stream<LLMEvent, AIError>
  /** Результат вызова, который исполняет Claude Code (или мы — по его просьбе). */
  readonly result: (
    call: ToolCall,
  ) => Effect.Effect<CoreTool.NormalizedResult, Tool.Error | Permission.DeclinedError | QuestionTool.CancelledError>
}

export interface Interface {
  /**
   * Нечего делать: новых сообщений для Claude Code нет, и сам он хода не начал. Так бывает, когда
   * чат разбудила отметка о фоновой задаче, после которой Claude Code продолжать не стал.
   */
  readonly idle: (context: SessionContext.Loaded) => Effect.Effect<boolean>
  readonly engine: (input: {
    readonly context: SessionContext.Loaded
    readonly agent: Agent.ID
    readonly messageID: SessionMessage.ID
    readonly metadataKey: string
    /** Вложения сообщений — так, как их показывает запрос модели: с путём к сохранённому файлу (#1308). */
    readonly attachments: ClaudeHistory.Attachments
  }) => Engine
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Buff/ClaudeTurn") {}

/** Инструменты Buff Code, которые получает Claude Code: то, чего у него самого нет. */
const BRIDGED = new Set(["send_file", "draw_image"])

const EMPTY = [{ type: "text" as const, text: "" }]

/** Сколько ждать, что Claude Code начнёт ход после своей фоновой задачи, мс. */
const TURN_WAIT = 3_000

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const engine = yield* ClaudeEngine.Service
    const permission = yield* Permission.Service
    const mcp = yield* Mcp.Service

    const make: Interface["engine"] = (input) => {
      const session = input.context.session
      // Чат субагента Claude Code читает его сообщения; инструменты исполняет сам Claude Code.
      const child = engine.subagent(session.id, input.metadataKey)
      if (child)
        return {
          stream: child,
          result: Effect.fnUntraced(function* (call) {
            const outcome = yield* engine.subagentResult(session.id, call.id)
            if (outcome.error) return yield* new Tool.Error({ message: text(outcome) || "The tool failed" })
            return { content: outcome.content.length > 0 ? outcome.content : EMPTY }
          }),
        }
      const execute = (call: { id: string; name: string; input: unknown }) =>
        input.context.tools.execute({
          sessionID: session.id,
          agent: input.agent,
          messageID: input.messageID,
          call: { type: "tool-call", id: call.id as ToolCall["id"], name: call.name, input: call.input },
        })

      // Вызовы, от которых человек отказался: ход на них останавливается, как у любой модели.
      const refused = new Map<string, Permission.DeclinedError | QuestionTool.CancelledError>()

      // Что о вызове знает Buff Code, а Claude Code в результате не вернёт (ответы на вопрос): для карточки.
      const known = new Map<string, Record<string, unknown>>()

      // Отказ человека приходит дефектом (см. Permission.assert): здесь он — ответ Claude Code.
      const declined = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.map((value) => ({ value })),
          Effect.catchCauseFilter(
            (cause) =>
              cause.reasons.some(
                (reason) =>
                  Cause.isDieReason(reason) &&
                  (reason.defect instanceof Permission.DeclinedError ||
                    reason.defect instanceof QuestionTool.CancelledError),
              )
                ? Result.succeed(cause)
                : Result.fail(cause),
            () => Effect.succeed({ declined: true as const }),
          ),
        )

      const ask = (request: ClaudeProtocol.CanUseTool) =>
        Effect.gen(function* () {
          const mapped = ClaudeTranslate.tool(request.tool_name, request.input)
          const asked = yield* declined(
            execute({ id: request.tool_use_id ?? `question-${Date.now()}`, name: "question", input: mapped.input }),
          )
          if ("declined" in asked) {
            if (request.tool_use_id) refused.set(request.tool_use_id, new QuestionTool.CancelledError())
            return ClaudeProtocol.deny("The user dismissed this question", true)
          }
          const answers = Array.isArray(asked.value.metadata?.answers) ? asked.value.metadata.answers : []
          if (request.tool_use_id && asked.value.metadata) known.set(request.tool_use_id, asked.value.metadata)
          return ClaudeProtocol.allow({
            ...request.input,
            answers: ClaudePermission.answers(request.input, answers as ReadonlyArray<ReadonlyArray<string>>),
          })
        }).pipe(Effect.catchTag("Tool.Error", (error) => Effect.succeed(ClaudeProtocol.deny(error.message))))

      const permit = (request: ClaudeProtocol.CanUseTool) =>
        Effect.gen(function* () {
          const mapped = ClaudeTranslate.tool(request.tool_name, request.input)
          // Наш инструмент спросит разрешение сам, когда будет исполняться.
          if (mapped.bridged) return ClaudeProtocol.allow(request.input)
          if (mapped.name === "question") return yield* ask(request)
          const wanted =
            mapped.name === "shell"
              ? yield* ClaudePermission.shell(mapped.input, session.location.directory)
              : ClaudePermission.request(mapped.name, mapped.input, session.location.directory)
          const file = typeof mapped.input.path === "string" ? mapped.input.path : ""
          const preview =
            wanted.action === "edit" && file
              ? ClaudePermission.preview(
                  mapped.name,
                  mapped.input,
                  session.location.directory,
                  yield* Effect.promise(() => readFile(file, "utf8").catch(() => undefined)),
                )
              : undefined
          if (preview && request.tool_use_id) known.set(request.tool_use_id, { files: [preview] })
          const asked = yield* declined(
            permission.assert({
              ...wanted,
              ...(preview ? { metadata: { files: [preview] } } : {}),
              sessionID: session.id,
              agent: input.agent,
              source: request.tool_use_id
                ? { type: "tool", messageID: input.messageID, id: request.tool_use_id }
                : undefined,
            }),
          )
          if ("declined" in asked) {
            if (request.tool_use_id) refused.set(request.tool_use_id, new Permission.DeclinedError())
            return ClaudeProtocol.deny("The user declined this tool call", true)
          }
          return ClaudeProtocol.allow(request.input)
        }).pipe(
          Effect.catchTag("Permission.BlockedError", (error) => Effect.succeed(ClaudeProtocol.deny(error.message))),
          Effect.catchTag("Permission.CorrectedError", (error) => Effect.succeed(ClaudeProtocol.deny(error.message))),
          Effect.catchTag("Session.NotFoundError", (error) => Effect.succeed(ClaudeProtocol.deny(error.message))),
        )

      const tools: ClaudeBridge.Tools = {
        // Из инструментов чата — те, что есть только у Buff Code: свои (файл в чат, рисунок) и
        // инструменты подключений (MCP), включённых для этого чата.
        list: mcp.tools().pipe(
          Effect.map((connected) => new Set(connected.map((tool) => tool.name))),
          Effect.map((connections) =>
            input.context.tools.definitions
              .filter((definition) => BRIDGED.has(definition.name) || connections.has(definition.name))
              .map((definition) => ({
                name: definition.name,
                description: definition.description,
                inputSchema: definition.inputSchema,
              })),
          ),
        ),
        call: (name, args, id) =>
          declined(execute({ id: id ?? `bridge-${Date.now()}`, name, input: args })).pipe(
            Effect.map(
              (done): ClaudeBridge.Outcome =>
                "declined" in done
                  ? { content: [{ type: "text", text: "The user declined this tool call" }], error: true }
                  : { content: done.value.content, error: false, metadata: done.value.metadata as never },
            ),
            Effect.catchTag("Tool.Error", (error) =>
              Effect.succeed<ClaudeBridge.Outcome>({ content: [{ type: "text", text: error.message }], error: true }),
            ),
          ),
      }

      const variant = input.context.model.ref.variant
      return {
        stream: engine.step({
          sessionID: session.id,
          cwd: session.location.directory,
          model: input.context.model.ref.id,
          effort: variant && variant !== "default" ? variant : undefined,
          anchor: ClaudeHistory.anchor(input.context.messages),
          messages: ClaudeHistory.fresh(input.context.messages, input.attachments),
          missed: ClaudeHistory.missed(input.context.messages, input.attachments),
          retold: ClaudeHistory.retold(input.context.messages, input.attachments),
          handlers: { permit, tools },
          metadataKey: input.metadataKey,
        }),
        result: Effect.fnUntraced(function* (call) {
          const outcome = yield* engine.result(session.id, call.id)
          const declined = refused.get(call.id)
          if (declined) {
            // Ход на отказе кончается и у Claude Code; его итог чату уже не нужен.
            yield* engine.halt(session.id)
            return yield* declined
          }
          if (outcome.error) return yield* new Tool.Error({ message: text(outcome) || "The tool failed" })
          return {
            content: outcome.content.length > 0 ? outcome.content : EMPTY,
            ...(outcome.metadata || known.has(call.id)
              ? { metadata: { ...known.get(call.id), ...outcome.metadata } }
              : {}),
          }
        }),
      }
    }

    const idle: Interface["idle"] = (context) =>
      Effect.gen(function* () {
        if (engine.subagent(context.session.id, "") !== undefined) return false
        if (ClaudeHistory.unseen(context.messages).length > 0) return false
        return !(yield* engine.unread(context.session.id, TURN_WAIT))
      })

    return Service.of({ engine: make, idle })
  }),
)

const text = (outcome: ClaudeBridge.Outcome) =>
  outcome.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n")

export const node = makeLocationNode({ service: Service, layer, deps: [ClaudeEngine.node, Permission.node, Mcp.node] })

// Buff (#1174): чат Buff Code, который ведёт установленный у человека Claude Code.
//
// На чат — один живой процесс `claude -p`: он держит разговор, сам исполняет свои инструменты и
// сам сжимает контекст. Buff Code шлёт в него сообщения человека и читает ход. Шаг Buff Code —
// один ответ модели: за ответом с вызовами инструментов идёт следующий шаг того же хода, и на
// границе между ними доставляется сообщение, набранное на ходу. Результаты инструментов приходят
// от Claude Code между шагами и отдаются ждущему их вызову.
//
// Где разговор Claude Code находится относительно истории Buff Code, говорит «якорь» последнего
// записанного шага: сессия Claude Code и её сообщение. Пока история идёт вперёд, процесс
// переиспользуется; после отката или в ответвлении чата процесс поднимается заново с нужного
// сообщения (в ответвлении — отдельной сессией Claude Code, исходная не трогается).
export * as ClaudeEngine from "./engine.js"

import { randomUUID } from "node:crypto"
import { AIError, InvalidProviderOutputError, LLMEvent, type Usage } from "@opencode/ai"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Cause, Context, Deferred, Effect, Exit, Layer, Option, Queue, Schedule, Schema, Scope, Stream } from "effect"
import { KV } from "../../kv.js"
import { SessionSchema } from "../../session/schema.js"
import { ClaudeBridge } from "./bridge.js"
import { ClaudeCli } from "./cli.js"
import { ClaudeCompacted } from "./compacted.js"
import { ClaudeErrors } from "./errors.js"
import { ClaudeOwn } from "./own.js"
import { ClaudeProtocol } from "./protocol.js"
import { ClaudeStatus } from "./status.js"
import { ClaudeTasks } from "./tasks.js"
import { ClaudeTranslate } from "./translate.js"

/** Сколько процесс без хода и фоновых задач ждёт следующего сообщения. */
const IDLE_MS = 10 * 60_000
/** Сколько прерванному ходу даётся на то, чтобы закончиться. */
const SETTLE = "20 seconds"

export interface Anchor {
  /** Сессия Claude Code. */
  readonly session: string
  /** Её сообщение, на котором кончается записанная история. */
  readonly uuid?: string
  /** Чат Buff Code, который эту сессию ведёт: другой чат продолжает её ответвлением. */
  readonly owner?: string
}

const AnchorSchema = Schema.Struct({
  session: Schema.String,
  uuid: Schema.optional(Schema.String),
  owner: Schema.optional(Schema.String),
})
const decodeAnchor = Schema.decodeUnknownOption(AnchorSchema)
export const anchor = (state: unknown): Anchor | undefined => Option.getOrUndefined(decodeAnchor(state))

export interface Handlers {
  /** Разрешение на инструмент или вопрос человеку: ответ в словах протокола (`allow` / `deny`). */
  readonly permit: (request: ClaudeProtocol.CanUseTool) => Effect.Effect<Record<string, unknown>>
  readonly tools: ClaudeBridge.Tools
}

export interface StepInput {
  /** Чат Buff Code. */
  readonly sessionID: string
  readonly cwd: string
  readonly model: string
  readonly effort?: string
  readonly anchor?: Anchor
  /** Новые сообщения человека. */
  readonly messages: ReadonlyArray<ReadonlyArray<ClaudeProtocol.ContentBlock>>
  /**
   * Ходы после якоря, которые Claude Code не закончил (#1175): нужны только процессу, запущенному
   * заново, — живой помнит их сам.
   */
  readonly missed?: ClaudeProtocol.ContentBlock
  /** Вся история чата до новых сообщений — для сессии, начатой заново вместо потерянной (#1310). */
  readonly retold?: ClaudeProtocol.ContentBlock
  readonly handlers: Handlers
  /** Под каким именем шаг несёт якорь. */
  readonly metadataKey: string
}

/** Блок о незаконченных ходах — перед первым новым сообщением; сообщений нет — и блока нет. */
export function withMissed(
  messages: ReadonlyArray<ReadonlyArray<ClaudeProtocol.ContentBlock>>,
  note: ClaudeProtocol.ContentBlock | undefined,
): ReadonlyArray<ReadonlyArray<ClaudeProtocol.ContentBlock>> {
  if (!note || messages.length === 0) return messages
  return [[note, ...messages[0]!], ...messages.slice(1)]
}

/** Окно лимита подписки. */
export interface Window {
  /** Доля 0..1. */
  readonly used: number
  /** Когда обнулится, мс. */
  readonly resets?: number
}
export type Limits = Readonly<Record<string, Window>>

export interface Interface {
  /** Один ответ модели в ходе чата. */
  readonly step: (input: StepInput) => Stream.Stream<LLMEvent, AIError>
  /** Результат вызова инструмента, когда Claude Code его исполнит. Прерывание ожидания прерывает ход. */
  readonly result: (sessionID: string, id: string) => Effect.Effect<ClaudeBridge.Outcome>
  /** Остановить идущий ход и забыть его непрочитанный остаток: чат дальше его не читает. */
  readonly halt: (sessionID: string) => Effect.Effect<void>
  /** Ждёт ли чат непрочитанный ход Claude Code: он начал его сам, когда кончилась фоновая задача. */
  readonly unread: (sessionID: string, wait: number) => Effect.Effect<boolean>
  /** Чат субагента: один его ответ за шаг; `undefined` — такого субагента сейчас нет. */
  readonly subagent: (childID: string, metadataKey: string) => Stream.Stream<LLMEvent, AIError> | undefined
  /** Результат вызова, который сделал субагент. */
  readonly subagentResult: (childID: string, id: string) => Effect.Effect<ClaudeBridge.Outcome>
  readonly close: (sessionID: string) => Effect.Effect<void>
  /** Лимиты подписки, какими их назвал последний ход. */
  readonly limits: Effect.Effect<Limits>
  /** Срок входа, каким его назвал последний ход, мс. */
  readonly loginExpires: Effect.Effect<number | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Buff/ClaudeEngine") {}

type Raw =
  | { readonly type: "line"; readonly line: string }
  | { readonly type: "exit"; readonly code: number | null; readonly stderr: string }

type Item =
  | { readonly type: "event"; readonly event: Record<string, unknown> }
  /** `more` — следом Claude Code ответит на сообщение, которое отложил до конца этого хода. */
  | { readonly type: "result"; readonly result: ClaudeProtocol.Result; readonly more: boolean }
  | { readonly type: "exit"; readonly code: number | null; readonly stderr: string }

interface Channel {
  readonly owner: string
  readonly proc: ClaudeCli.Process
  readonly scope: Scope.Closeable
  readonly items: Queue.Queue<Item>
  readonly results: Map<string, Deferred.Deferred<ClaudeBridge.Outcome>>
  readonly controls: Map<string, Deferred.Deferred<void>>
  readonly effort: string | undefined
  model: string
  handlers: Handlers
  /** Сессия Claude Code — из её первого события. */
  session: string | undefined
  /** Последнее сообщение модели в потоке. */
  latest: string | undefined
  /** Незаконченные ходы, которых этот процесс не видел: уходят с первым сообщением. */
  missed: ClaudeProtocol.ContentBlock | undefined
  /** Сообщение, которым кончается шаг, отданный Buff Code последним: с ним сверяется история. */
  served: string | undefined
  /** Claude Code сжал историю и сейчас назовёт сводку (#1310). */
  compacting: boolean
  /** Сколько ходов Claude Code начал: по сообщению человека или сам, после фоновой задачи. */
  started: number
  /** Сколько из них он закончил. */
  ended: number
  /** Итоги скольких ходов Buff Code уже прочёл: остальное ждёт шага. */
  consumed: number
  /** Шаг Buff Code сейчас читает ход. */
  reading: boolean
  /** Сообщения, посланные в идущий ход, которые Claude Code отложил и ещё не взял (#1298). */
  readonly postponed: Set<string>
  /** Прерванный ход доделывается: его остаток никому не нужен. */
  settling: Deferred.Deferred<void> | undefined
  /** Категория отказа, названная в сообщении модели. */
  failure: string | undefined
  /** Идущие задачи Claude Code (субагенты, фоновые команды): пока они есть, процесс не гасится. */
  readonly tasks: Map<string, Task>
  /** Что Buff Code знает о вызове, запустившем задачу: с этим его карточка попадает в «Фоновую работу». */
  readonly launched: Map<string, Record<string, string>>
  dead: boolean
  touched: number
  seq: number
}

type SubLine =
  | { readonly type: "assistant"; readonly line: Extract<ClaudeProtocol.Output, { type: "assistant" }> }
  | { readonly type: "results"; readonly results: ReadonlyArray<ClaudeTranslate.ToolResult> }
  | { readonly type: "end" }

interface Task {
  readonly info: ClaudeTasks.Info
  readonly toolUse: string | undefined
  readonly channel: Channel
  /** Сообщения субагента — по порядку, для шагов его чата. */
  readonly lines: Queue.Queue<SubLine>
  readonly results: Map<string, Deferred.Deferred<ClaudeBridge.Outcome>>
  ended: boolean
}

const invalid = (message: string) => new AIError({ reason: new InvalidProviderOutputError({ message }) })

const INTERRUPTED: ClaudeBridge.Outcome = {
  content: [{ type: "text", text: "Tool execution interrupted" }],
  error: true,
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const scope = yield* Scope.Scope
    const kv = yield* KV.Service
    const channels = new Map<string, Channel>()
    /** Идущие субагенты — по их чатам. */
    const children = new Map<string, Task>()
    const state: { limits: Record<string, Window>; loginExpires: number | undefined } = {
      limits: {},
      loginExpires: undefined,
    }

    const deferred = (channel: Channel, id: string) =>
      Effect.gen(function* () {
        const existing = channel.results.get(id)
        if (existing) return existing
        const created = yield* Deferred.make<ClaudeBridge.Outcome>()
        channel.results.set(id, created)
        return created
      })

    const settle = (channel: Channel, id: string, outcome: ClaudeBridge.Outcome) =>
      deferred(channel, id).pipe(Effect.flatMap((waiting) => Deferred.succeed(waiting, outcome)))

    const tools = (channel: Channel): ClaudeBridge.Tools => ({
      list: Effect.suspend(() => channel.handlers.tools.list),
      // Исполнили мы — результат с нашими метаданными уходит и в ленту, и Claude Code.
      call: (name, input, id) =>
        channel.handlers.tools
          .call(name, input, id)
          .pipe(Effect.tap((outcome) => (id ? settle(channel, id, outcome) : Effect.void))),
    })

    const request = Effect.fn("ClaudeEngine.request")(function* (
      channel: Channel,
      item: ClaudeProtocol.ControlRequest,
    ) {
      const permission = Option.getOrUndefined(Schema.decodeUnknownOption(ClaudeProtocol.CanUseTool)(item.request))
      if (permission) {
        channel.proc.write(ClaudeProtocol.respond(item.request_id, yield* channel.handlers.permit(permission)))
        return
      }
      const mcp = Option.getOrUndefined(Schema.decodeUnknownOption(ClaudeProtocol.McpMessage)(item.request))
      if (mcp?.server_name === ClaudeTranslate.BRIDGE) {
        const reply = yield* ClaudeBridge.answer(mcp.message, tools(channel))
        channel.proc.write(ClaudeProtocol.respond(item.request_id, { mcp_response: reply }))
        return
      }
      channel.proc.write(ClaudeProtocol.refuse(item.request_id, `Unsupported request: ${item.request.subtype}`))
    })

    const owner = (channel: Channel, toolUse: string) =>
      Array.from(channel.tasks.values()).find((task) => task.toolUse === toolUse)

    /** Claude Code запустил субагента или фоновую команду. */
    const launch = Effect.fn("ClaudeEngine.launch")(function* (
      channel: Channel,
      item: Extract<ClaudeProtocol.Output, { subtype: "task_started" }>,
    ) {
      const agent = item.task_type === "local_agent"
      if (!agent && !item.is_backgrounded) return
      const info: ClaudeTasks.Info = {
        id: item.task_id,
        kind: agent ? "agent" : "shell",
        publicID: agent ? SessionSchema.ID.create() : ClaudeTasks.shellID(item.task_id),
        description: item.description ?? "",
        ...(item.prompt ? { prompt: item.prompt } : {}),
        ...(item.subagent_type ? { agent: item.subagent_type } : {}),
        started: Date.now(),
      }
      const task: Task = {
        info,
        toolUse: item.tool_use_id ?? undefined,
        channel,
        lines: yield* Queue.unbounded<SubLine>(),
        results: new Map(),
        ended: false,
      }
      channel.tasks.set(item.task_id, task)
      if (agent) children.set(info.publicID, task)
      ClaudeTasks.running.set(info.publicID, {
        parent: channel.owner,
        ...(item.is_backgrounded ? { background: info } : {}),
        stop: Effect.suspend(() => control(channel, { subtype: "stop_task", task_id: item.task_id })),
      })
      // Карточка вызова, запустившего задачу, — в «Фоновую работу», пока о завершении не сказано.
      if (task.toolUse)
        channel.launched.set(task.toolUse, {
          ...(item.is_backgrounded ? { status: "running" } : {}),
          ...(agent ? { sessionID: info.publicID } : { shellID: info.publicID }),
        })
      ClaudeTasks.emit({ type: "started", parent: channel.owner, task: info })
    })

    const finished = Effect.fn("ClaudeEngine.finished")(function* (task: Task, status: string, summary: string) {
      if (task.ended) return
      task.ended = true
      task.channel.tasks.delete(task.info.id)
      ClaudeTasks.running.delete(task.info.publicID)
      yield* Queue.offer(task.lines, { type: "end" })
      ClaudeTasks.emit({ type: "finished", parent: task.channel.owner, task: task.info, status, summary })
    })

    const stop = (channel: Channel) =>
      channel.proc.write(ClaudeProtocol.control(`buff-${++channel.seq}`, { subtype: "interrupt" }))

    const dispatch = Effect.fn("ClaudeEngine.dispatch")(function* (channel: Channel, item: ClaudeProtocol.Output) {
      channel.touched = Date.now()
      switch (item.type) {
        case "system":
          if (item.subtype === "init") {
            // #1253: сессия — этого чата: импорт чатов Claude Code её не предложит. Не записалось — ход важнее.
            if (channel.session !== item.session_id)
              yield* ClaudeOwn.remember(kv, item.session_id, channel.owner).pipe(Effect.ignoreCause)
            channel.session = item.session_id
            channel.started++
            // Ход, которого никто не читает и не ждёт, начал сам Claude Code.
            if (!channel.reading && !channel.settling) ClaudeTasks.emit({ type: "turn", parent: channel.owner })
            // Человек остановил чат, а Claude Code взялся за отложенное сообщение: остановить и это.
            if (channel.settling) stop(channel)
          }
          if (item.subtype === "task_started") yield* launch(channel, item)
          if (item.subtype === "task_notification") {
            const task = channel.tasks.get(item.task_id)
            if (task) yield* finished(task, item.status, item.summary ?? "")
          }
          if (item.subtype === "compact_boundary") channel.compacting = true
          return
        case "stream_event":
          // Ход субагента идёт в его чат, а не в ответ основной модели.
          if (item.parent_tool_use_id) return
          if (channel.started === channel.ended) channel.started++
          if (!channel.settling) yield* Queue.offer(channel.items, { type: "event", event: item.event })
          return
        case "assistant":
          if (item.parent_tool_use_id) {
            const task = owner(channel, item.parent_tool_use_id)
            if (task) yield* Queue.offer(task.lines, { type: "assistant", line: item })
            return
          }
          channel.compacting = false
          channel.latest = item.uuid ?? channel.latest
          channel.failure = item.error ?? channel.failure
          return
        case "user":
          if (item.parent_tool_use_id) {
            const task = owner(channel, item.parent_tool_use_id)
            const results = ClaudeTranslate.results(item.message.content)
            if (task && results.length > 0) yield* Queue.offer(task.lines, { type: "results", results })
            return
          }
          if (channel.compacting && item.uuid && typeof item.message.content === "string") {
            channel.compacting = false
            channel.latest = item.uuid
            if (channel.session && channel.served)
              yield* ClaudeCompacted.remember(kv, channel.session, {
                before: channel.served,
                summary: item.uuid,
              }).pipe(Effect.ignoreCause)
          }
          for (const result of ClaudeTranslate.results(item.message.content)) {
            const metadata = channel.launched.get(result.id)
            channel.launched.delete(result.id)
            yield* settle(channel, result.id, {
              content: result.content,
              error: result.error,
              ...(metadata ? { metadata } : {}),
            })
          }
          return
        case "result":
          channel.ended = Math.min(channel.started, channel.ended + 1)
          if (item.credential_expires_at) {
            state.loginExpires = Date.parse(item.credential_expires_at)
            ClaudeStatus.observed.expires = state.loginExpires
          }
          if (channel.settling) {
            channel.consumed = channel.ended
            if (channel.postponed.size > 0) return
            yield* Deferred.succeed(channel.settling, undefined)
            channel.settling = undefined
            return
          }
          yield* Queue.offer(channel.items, { type: "result", result: item, more: channel.postponed.size > 0 })
          return
        case "command_lifecycle":
          if (item.state === "queued") channel.postponed.add(item.command_uuid)
          else channel.postponed.delete(item.command_uuid)
          return
        case "rate_limit_event":
          for (const [name, window] of Object.entries(item.rate_limit_info.unifiedWindows ?? {}))
            if (typeof window.utilization === "number") {
              ClaudeStatus.observe(name, window.utilization, window.resetsAt ?? undefined)
              state.limits[name] = {
                used: window.utilization,
                ...(window.resetsAt ? { resets: window.resetsAt * 1000 } : {}),
              }
            }
          return
        case "control_request":
          yield* request(channel, item).pipe(Effect.forkIn(channel.scope))
          return
        case "control_response": {
          const waiting = channel.controls.get(item.response.request_id)
          channel.controls.delete(item.response.request_id)
          if (waiting) yield* Deferred.succeed(waiting, undefined)
          return
        }
      }
    })

    const died = Effect.fn("ClaudeEngine.died")(function* (channel: Channel, code: number | null, stderr: string) {
      channel.dead = true
      if (channels.get(channel.owner) === channel) channels.delete(channel.owner)
      for (const waiting of channel.results.values()) yield* Deferred.succeed(waiting, INTERRUPTED)
      for (const waiting of channel.controls.values()) yield* Deferred.succeed(waiting, undefined)
      if (channel.settling) yield* Deferred.succeed(channel.settling, undefined)
      for (const task of Array.from(channel.tasks.values())) yield* finished(task, "failed", "Claude Code exited")
      yield* Queue.offer(channel.items, { type: "exit", code, stderr })
    })

    const open = Effect.fn("ClaudeEngine.open")(function* (input: StepInput, at: string | undefined) {
      const bin = ClaudeCli.binary()
      if (!bin) return yield* ClaudeErrors.exited(null, "Claude Code is not installed")
      const raw = yield* Queue.unbounded<Raw>()
      const own = yield* Scope.fork(scope)
      const channel: Channel = {
        owner: input.sessionID,
        proc: ClaudeCli.open(
          bin,
          {
            cwd: input.cwd,
            model: input.model,
            effort: input.effort,
            bridges: [ClaudeTranslate.BRIDGE],
            resume: input.anchor
              ? {
                  session: input.anchor.session,
                  at,
                  fork: input.anchor.owner !== input.sessionID,
                }
              : undefined,
          },
          {
            line: (line) => Queue.offerUnsafe(raw, { type: "line", line }),
            exit: (code, stderr) => Queue.offerUnsafe(raw, { type: "exit", code, stderr }),
          },
        ),
        scope: own,
        items: yield* Queue.unbounded<Item>(),
        results: new Map(),
        controls: new Map(),
        effort: input.effort,
        model: input.model,
        handlers: input.handlers,
        session: undefined,
        latest: at,
        served: input.anchor?.uuid,
        missed: input.missed,
        compacting: false,
        started: 0,
        ended: 0,
        consumed: 0,
        reading: false,
        postponed: new Set(),
        settling: undefined,
        failure: undefined,
        tasks: new Map(),
        launched: new Map(),
        dead: false,
        touched: Date.now(),
        seq: 0,
      }
      yield* Effect.addFinalizer(() => Effect.sync(() => channel.proc.kill())).pipe(Scope.provide(own))
      yield* Effect.gen(function* () {
        while (true) {
          const next = yield* Queue.take(raw)
          if (next.type === "exit") return yield* died(channel, next.code, next.stderr)
          const item = ClaudeProtocol.decode(next.line)
          if (item) yield* dispatch(channel, item)
        }
      }).pipe(Effect.forkIn(own))
      channels.set(input.sessionID, channel)
      return channel
    })

    const shut = (channel: Channel) =>
      Effect.gen(function* () {
        if (channels.get(channel.owner) === channel) channels.delete(channel.owner)
        channel.dead = true
        for (const task of Array.from(channel.tasks.values()))
          yield* finished(task, "stopped", "Claude Code was closed")
        yield* Scope.close(channel.scope, Exit.void)
      })

    const control = Effect.fn("ClaudeEngine.control")(function* (channel: Channel, body: ClaudeProtocol.Control) {
      const id = `buff-${++channel.seq}`
      const waiting = yield* Deferred.make<void>()
      channel.controls.set(id, waiting)
      channel.proc.write(ClaudeProtocol.control(id, body))
      yield* Deferred.await(waiting).pipe(Effect.timeoutOption("10 seconds"))
    })

    /** Остановить идущий ход: его остаток дочитывается в никуда, ждущие результата вызовы получают отказ. */
    const interrupt = Effect.fn("ClaudeEngine.interrupt")(function* (channel: Channel) {
      if (channel.dead || channel.settling) return
      // Ход уже кончился сам: непрочитанный остаток просто не нужен.
      if (channel.started === channel.ended) {
        channel.consumed = channel.ended
        yield* Queue.clear(channel.items)
        return
      }
      channel.settling = yield* Deferred.make<void>()
      yield* Queue.clear(channel.items)
      for (const [id, waiting] of channel.results) {
        yield* Deferred.succeed(waiting, INTERRUPTED)
        channel.results.delete(id)
      }
      stop(channel)
    })

    /** Процесс чата, стоящий там же, где история; иначе — новый, поднятый с якоря истории. */
    const acquire = Effect.fn("ClaudeEngine.acquire")(function* (input: StepInput, fromEnd: boolean) {
      const current = channels.get(input.sessionID)
      if (current && !current.dead) {
        if (current.settling) {
          const settled = yield* Deferred.await(current.settling).pipe(Effect.timeoutOption(SETTLE))
          if (Option.isNone(settled)) yield* shut(current)
        }
        const unread = current.started > current.consumed
        const inPlace = unread || (current.served === input.anchor?.uuid && current.effort === input.effort)
        if (!current.dead && inPlace) {
          if (current.model !== input.model && !unread) {
            yield* control(current, { subtype: "set_model", model: input.model })
            current.model = input.model
          }
          return current
        }
        if (!current.dead) yield* shut(current)
      }
      if (!input.anchor || fromEnd) return yield* open(input, undefined)
      const place = yield* ClaudeCompacted.recall(kv, input.anchor.session)
      return yield* open(input, place && place.before === input.anchor.uuid ? place.summary : input.anchor.uuid)
    })

    /** Места, с которого продолжать, в сессии нет (#1310): другая попытка вместо отказа. */
    const step = (input: StepInput): Stream.Stream<LLMEvent, AIError> =>
      attempt(input, false).pipe(
        Stream.catch((error) => {
          const anchor = input.anchor
          if (!anchor?.uuid || !ClaudeCompacted.lost(error.message)) return Stream.fail(error)
          return Stream.unwrap(
            Effect.gen(function* () {
              const current = channels.get(input.sessionID)
              if (current) yield* shut(current)
              const place = yield* ClaudeCompacted.recall(kv, anchor.session)
              if (ClaudeCompacted.instead(input.sessionID, anchor, place) === "end") return attempt(input, true)
              return attempt({ ...input, anchor: undefined, missed: input.retold }, false)
            }),
          )
        }),
      )

    const attempt = (input: StepInput, fromEnd: boolean): Stream.Stream<LLMEvent, AIError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const channel = yield* acquire(input, fromEnd)
          channel.handlers = input.handlers
          channel.touched = Date.now()
          if (input.messages.length === 0 && channel.started === channel.consumed)
            return yield* invalid("Claude Code has no turn to continue")
          // Пока Claude Code в ходу, сообщение уходит ему на ближайшую границу, иначе начинает новый ход.
          for (const message of withMissed(input.messages, channel.missed))
            channel.proc.write(
              ClaudeProtocol.user(message, channel.started > channel.ended ? { uuid: randomUUID() } : undefined),
            )
          if (input.messages.length > 0) {
            channel.failure = undefined
            channel.missed = undefined
          }
          channel.reading = true

          const out = yield* Queue.unbounded<LLMEvent, AIError | Cause.Done>()
          let completed = false
          const finish = (event: LLMEvent) =>
            Effect.suspend(() => {
              if (event.type !== "step-finish") return Queue.offer(out, event)
              channel.served = channel.latest
              return Queue.offer(
                out,
                LLMEvent.stepFinish({
                  index: event.index,
                  reason: event.reason,
                  usage: event.usage,
                  providerMetadata: {
                    [input.metadataKey]: {
                      session: channel.session ?? input.anchor?.session ?? "",
                      ...(channel.latest ? { uuid: channel.latest } : {}),
                      owner: input.sessionID,
                    },
                  },
                }),
              )
            })
          const pump = Effect.gen(function* () {
            let message = ClaudeTranslate.message()
            // Ответ без вызовов — последний в ходе, но закрывает его итог: до него шаг не кончен.
            let held: LLMEvent | undefined
            let spoke = false
            let used: Usage | undefined
            while (true) {
              const item = yield* Queue.take(channel.items)
              if (item.type === "exit") return yield* ClaudeErrors.exited(item.code, item.stderr)
              if (item.type === "result") {
                channel.consumed++
                // Отложенному ходу начаться ещё предстоит: он объявляется чуть позже этого итога (#1298).
                const more = item.more || channel.started > channel.consumed
                if (item.result.is_error)
                  return yield* ClaudeErrors.from({
                    text: item.result.result ?? item.result.errors?.join("\n") ?? "",
                    category: channel.failure,
                    status: item.result.api_error_status ?? undefined,
                    subtype: item.result.subtype,
                  })
                // Ход без ответа модели (команда Claude Code) — его итог текстом.
                if (!spoke && item.result.result) {
                  yield* Queue.offer(out, LLMEvent.textStart({ id: "result" }))
                  yield* Queue.offer(out, LLMEvent.textDelta({ id: "result", text: item.result.result }))
                  yield* Queue.offer(out, LLMEvent.textEnd({ id: "result" }))
                }
                // Следом уже идёт ещё один ход (сообщение пришлось на самый конец этого): шаг его дочитает.
                if (!held && !spoke && !item.result.result && more) continue
                if (more && held) {
                  held = undefined
                  message = ClaudeTranslate.message()
                  continue
                }
                yield* finish(
                  held ??
                    LLMEvent.stepFinish({
                      index: 0,
                      reason: { normalized: "stop" },
                      usage: used ?? ClaudeTranslate.usage(item.result.usage),
                    }),
                )
                return
              }
              if (item.event.type === "message_start" && held) {
                // За ответом без вызовов пришёл ещё один (продолжение длинного ответа): это тот же шаг.
                held = undefined
                message = ClaudeTranslate.message()
              }
              for (const event of message.push(item.event)) {
                if (event.type !== "step-finish") {
                  spoke = true
                  yield* Queue.offer(out, event)
                  continue
                }
                used = event.usage
                if (message.finished()?.reason !== "tool-calls") {
                  held = event
                  continue
                }
                // Только служебные вызовы Claude Code: показать нечего, шаг продолжается его следующим ответом.
                if (message.finished()?.tools.length === 0) {
                  message = ClaudeTranslate.message()
                  continue
                }
                yield* finish(event)
                return
              }
            }
          }).pipe(
            Effect.matchCauseEffect({
              onSuccess: () =>
                Effect.sync(() => {
                  completed = true
                  channel.reading = false
                  Queue.endUnsafe(out)
                }),
              onFailure: (cause) =>
                Effect.sync(() => {
                  completed = !Cause.hasInterrupts(cause)
                  channel.reading = false
                  Queue.failCauseUnsafe(out, cause)
                }),
            }),
          )
          yield* Effect.addFinalizer(() => (completed ? Effect.void : interrupt(channel)))
          yield* pump.pipe(Effect.forkScoped)
          return Stream.fromQueue(out)
        }),
      )

    const result = (sessionID: string, id: string) =>
      Effect.suspend(() => {
        const channel = channels.get(sessionID)
        if (!channel || channel.dead) return Effect.succeed(INTERRUPTED)
        return deferred(channel, id).pipe(
          Effect.flatMap(Deferred.await),
          Effect.onInterrupt(() => interrupt(channel)),
          Effect.ensuring(Effect.sync(() => channel.results.delete(id))),
        )
      })

    /**
     * Шаг чата субагента: один его ответ. Ответ с вызовами кончается, когда приходят их результаты;
     * ответ без вызовов — когда Claude Code говорит, что субагент закончил.
     */
    const subagent = (childID: string, metadataKey: string): Stream.Stream<LLMEvent, AIError> | undefined => {
      const task = children.get(childID)
      if (!task) return undefined
      return Stream.unwrap(
        Effect.gen(function* () {
          const out = yield* Queue.unbounded<LLMEvent, AIError | Cause.Done>()
          let completed = false
          const pump = Effect.gen(function* () {
            const seen = { blocks: 0, usage: undefined as Usage | undefined }
            // Вызовы этого ответа, результата которых ещё нет: шаг кончается, когда пришли все.
            const waiting = new Set<string>()
            const finish = (reason: "tool-calls" | "stop") =>
              Queue.offer(
                out,
                LLMEvent.stepFinish({
                  index: 0,
                  reason: { normalized: reason },
                  usage: seen.usage ?? ClaudeTranslate.usage(undefined),
                  // Чат субагента сам сессию Claude Code не ведёт: якоря у его шагов нет.
                  providerMetadata: { [metadataKey]: {} },
                }),
              )
            while (true) {
              const next = yield* Queue.take(task.lines)
              if (next.type === "end") {
                // Субагент закончил (или остановлен): вызовы без результата его уже не получат.
                children.delete(childID)
                for (const id of waiting) yield* settleChild(task, id, INTERRUPTED)
                return yield* finish(waiting.size > 0 ? "tool-calls" : "stop")
              }
              if (next.type === "results") {
                // Результат служебного вызова Claude Code (его в ленте нет) шаг не заканчивает.
                const shown = next.results.filter((result) => waiting.delete(result.id))
                for (const result of shown)
                  yield* settleChild(task, result.id, { content: result.content, error: result.error })
                if (shown.length > 0 && seen.blocks > 0 && waiting.size === 0) return yield* finish("tool-calls")
                continue
              }
              const events = ClaudeTasks.events(next.line.message.content, `${childID}:${seen.blocks}`)
              seen.blocks += next.line.message.content.length
              seen.usage = ClaudeTranslate.usage(next.line.message.usage) ?? seen.usage
              for (const event of events) {
                if (event.type === "tool-call") waiting.add(event.id)
                yield* Queue.offer(out, event)
              }
            }
          }).pipe(
            Effect.matchCauseEffect({
              onSuccess: () =>
                Effect.sync(() => {
                  completed = true
                  Queue.endUnsafe(out)
                }),
              onFailure: (cause) =>
                Effect.sync(() => {
                  completed = !Cause.hasInterrupts(cause)
                  Queue.failCauseUnsafe(out, cause)
                }),
            }),
          )
          // Чат субагента остановили — останавливается и субагент у Claude Code.
          yield* Effect.addFinalizer(() =>
            completed || task.ended
              ? Effect.void
              : control(task.channel, { subtype: "stop_task", task_id: task.info.id }),
          )
          yield* pump.pipe(Effect.forkScoped)
          return Stream.fromQueue(out)
        }),
      )
    }

    const childDeferred = (task: Task, id: string) =>
      Effect.gen(function* () {
        const existing = task.results.get(id)
        if (existing) return existing
        const created = yield* Deferred.make<ClaudeBridge.Outcome>()
        task.results.set(id, created)
        return created
      })

    const settleChild = (task: Task, id: string, outcome: ClaudeBridge.Outcome) =>
      childDeferred(task, id).pipe(Effect.flatMap((waiting) => Deferred.succeed(waiting, outcome)))

    const subagentResult = (childID: string, id: string) =>
      Effect.suspend(() => {
        const task = children.get(childID)
        if (!task) return Effect.succeed(INTERRUPTED)
        return childDeferred(task, id).pipe(Effect.flatMap(Deferred.await))
      })

    /** Есть ли у чата непрочитанный ход; `wait` мс — на то, чтобы Claude Code успел его начать. */
    const unread = (sessionID: string, wait: number) =>
      Effect.gen(function* () {
        const has = () => {
          const channel = channels.get(sessionID)
          return channel !== undefined && !channel.dead && channel.started > channel.consumed
        }
        const until = Date.now() + wait
        while (!has() && Date.now() < until) yield* Effect.sleep("100 millis")
        return has()
      })

    // Процесс без хода и фоновых задач не держится вечно: следующий ход поднимет его с якоря.
    yield* Effect.gen(function* () {
      for (const channel of channels.values())
        if (channel.started === channel.consumed && channel.tasks.size === 0 && Date.now() - channel.touched > IDLE_MS)
          yield* shut(channel)
    }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.forkIn(scope))

    return Service.of({
      step,
      result,
      unread,
      subagent,
      subagentResult,
      halt: (sessionID) =>
        Effect.suspend(() => {
          const channel = channels.get(sessionID)
          return channel ? interrupt(channel) : Effect.void
        }),
      close: (sessionID) =>
        Effect.suspend(() => {
          const channel = channels.get(sessionID)
          return channel ? shut(channel) : Effect.void
        }),
      limits: Effect.sync(() => ({ ...state.limits })),
      loginExpires: Effect.sync(() => state.loginExpires),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [KV.node] })

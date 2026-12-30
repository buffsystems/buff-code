export * as SessionRunnerLLM from "./llm.js"

import { BuffAttachment } from "@opencode/schema/buff-attachment"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { LanguageModel, LLMRequest, Message, ToolChoice } from "@opencode/ai"
import { and, desc, eq, sql } from "drizzle-orm"
import { Cause, Effect, Exit, FiberMap, Layer } from "effect"
import { Database } from "../../database/database.js"
import { Bus } from "../../bus.js"
import { BuffDcpForced } from "../../buff/dcp-forced.js"
import { BuffLongChatGate } from "../../buff/long-chat-gate.js"
import { BuffMemoryUnsaved } from "../../buff/memory-unsaved.js"
import { Config } from "../../config.js"
import { Form } from "../../form.js"
import { KV } from "../../kv.js"
import { LocationLifecycle } from "../../location-lifecycle.js"
import { InstructionState } from "../instruction-state.js"
import { SessionCompaction } from "../compaction.js"
import { SessionContext } from "../context.js"
import { SessionEvent } from "../event.js"
import { SessionInbox } from "../inbox.js"
import { SessionHistory } from "../history.js"
import { SessionProviderContext } from "../provider-context.js"
import { SessionModelRequest } from "../model-request.js"
import { SessionModelTransport } from "../model-transport.js"
import { SessionMessage } from "../message.js"
import { SessionSchema } from "../schema.js"
import { SessionStore } from "../store.js"
import { SessionMessageTable } from "../sql.js"
import { SessionTitle } from "../title.js"
import { DrainResult, Service, type Interface } from "./index.js"
import { Snapshot } from "../../snapshot.js"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { llmClient } from "../../effect/app-node-platform.js"
import { StepFailedError } from "../error.js"
import { SessionRunnerRetry } from "./retry.js"
import { SessionStep } from "./step.js"
import { ToolOutput } from "../../tool-output.js"
import { Plugin } from "../../plugin.js"
import { MAX_STEPS_PROMPT } from "./max-steps.js"
import { BuffRepeatGuard } from "../../buff/repeat-guard.js"
import { BuffThinkingBudget } from "../../buff/thinking-budget.js"
import { ClaudeHistory } from "../../buff/claude/history.js"
import { ClaudeTurn } from "../../buff/claude/turn.js"

const CONTINUE_AFTER_INCOMPLETE_STREAM =
  "The previous response was interrupted. Continue from where you left off without repeating completed content."

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const lifecycle = yield* LocationLifecycle.Service
    const store = yield* SessionStore.Service
    const context = yield* SessionContext.Service
    const modelTransport = yield* SessionModelTransport.Service
    const db = (yield* Database.Service).db
    const compaction = yield* SessionCompaction.Service
    const plugins = yield* Plugin.Service
    const title = yield* SessionTitle.Service
    const steps = yield* SessionStep.make
    const config = yield* Config.Service
    const forms = yield* Form.Service
    const kv = yield* KV.Service
    const claudeTurn = yield* ClaudeTurn.Service
    // Title generation starts once input is visible and must not delay model execution.
    const titles = yield* FiberMap.make<SessionSchema.ID, void, never>()

    const drain = Effect.fn("SessionRunner.drain")(function* (input: Parameters<Interface["drain"]>[0]) {
      const sessionID = input.sessionID
      let force = input.force
      let continuing = input.continuation !== undefined
      let step = input.continuation?.step ?? 1
      let entering = true
      const promotable = input.promotable ?? "input"
      if (!force && !continuing) {
        const pending = yield* SessionInbox.nextPromotable(db, sessionID, "input")
        if (!pending) return DrainResult.Complete()
        const control = pending.type === "compaction" || pending.type === "move"
        if (promotable === "steer" && pending.delivery === "queue" && !control) return DrainResult.Complete()
      }
      yield* plugins.awaitActivation
      yield* settleStaleCompactions(sessionID)
      yield* settleStaleToolCalls(sessionID)
      // Buff (#1145): each new message of the person is checked once for a long chat after a pause.
      const checked = new Set<string>()

      const advanceToStep = Effect.fn("SessionRunner.advanceToStep")(() =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            while (true) {
              if (lifecycle.isClosed()) {
                yield* restore(modelTransport.close(sessionID))
                return DrainResult.Reloaded({ force, continuation: continuing ? { step } : undefined })
              }
              // Location entry and idle boundaries allow queued controls, not necessarily queued prompts.
              const pending = yield* SessionInbox.serialized(
                sessionID,
                Effect.gen(function* () {
                  const next = yield* SessionInbox.nextPromotable(
                    db,
                    sessionID,
                    entering || !continuing ? "input" : "steer",
                  )
                  if (next?.type === "compaction")
                    yield* bus.publishAll([
                      [SessionEvent.InboxDelivered, { sessionID, inboxID: next.id }],
                      [SessionEvent.Compaction.Started, { sessionID, reason: "manual", recent: "", inputID: next.id }],
                    ])
                  if (next?.type === "move")
                    yield* restore(
                      Effect.gen(function* () {
                        yield* modelTransport.close(sessionID)
                        yield* bus.publishAll([
                          [SessionEvent.InboxDelivered, { sessionID, inboxID: next.id }],
                          [SessionEvent.Moved, { sessionID, ...next.payload }],
                        ])
                      }),
                    )
                  return next
                }),
              )
              if (!continuing && pending?.delivery !== "steer") {
                entering = true
                step = 1
              }
              if (pending?.type === "move")
                return DrainResult.Moved({ continuation: continuing ? { step } : undefined })
              if (pending?.type === "compaction") {
                const session = yield* store.get(sessionID)
                if (!session) return yield* Effect.die(new Error(`Session not found: ${sessionID}`))
                const compacted = yield* restore(
                  Effect.gen(function* () {
                    return yield* compaction.compactManual({
                      session,
                      resolveContext: (session) =>
                        Effect.gen(function* () {
                          const selected = yield* context.select(session.id)
                          const model = yield* context.resolveModel(selected.session)
                          // Preview updates without admitting them after the already-delivered compaction marker.
                          const history = yield* SessionHistory.preview(
                            db,
                            session.id,
                            selected.instructions,
                            SessionProviderContext.provenance(model) ?? "local",
                          )
                          return {
                            session: selected.session,
                            agent: selected.agent,
                            tools: selected.tools,
                            model,
                            initial: history.initial,
                            opening: history.opening,
                            messages: history.messages,
                            instructionUpdate: history.instructionUpdate,
                          }
                        }),
                      prepare: context.request.compaction,
                      messages: yield* store.context(sessionID),
                      inputID: pending.id,
                      started: true,
                    })
                  }),
                ).pipe(Effect.exit)
                if (Exit.isFailure(compacted)) {
                  yield* bus.publish(SessionEvent.Compaction.Failed, {
                    sessionID,
                    reason: "manual",
                    error: Cause.hasInterruptsOnly(compacted.cause)
                      ? { type: "aborted", message: "Compaction cancelled" }
                      : { type: "compaction.failed", message: Cause.pretty(compacted.cause) },
                    inputID: pending.id,
                  })
                  return yield* Effect.failCause(compacted.cause)
                }
                force = false
                continue
              }
              if (!force && !continuing && (!pending || (pending.delivery === "queue" && promotable === "steer")))
                return DrainResult.Complete()
              if (entering && !continuing && pending?.type === "user" && !checked.has(pending.id)) {
                checked.add(pending.id)
                yield* restore(shortenLongChat(sessionID))
              }
              const ready = yield* restore(
                Effect.gen(function* () {
                  const selected = yield* prepareContext(sessionID)
                  const promoted = yield* SessionInbox.promote(
                    db,
                    bus,
                    sessionID,
                    entering && !continuing ? promotable : "steer",
                  )
                  // A control admitted during context preparation owns this boundary.
                  if (promoted === undefined) return undefined
                  if (promoted > 0 && !selected.session.parentID && SessionTitle.isUntitled(selected.session))
                    yield* FiberMap.run(titles, sessionID, title.generate(sessionID), {
                      onlyIfMissing: true,
                    })
                  if (promoted > 0) step = 1
                  return { _tag: "Ready" as const, context: yield* context.load(selected) }
                }),
              )
              if (ready) return ready
            }
          }),
        ),
      )

      while (true) {
        const next = yield* advanceToStep()
        if (next._tag !== "Ready") return next
        continuing = yield* runStep(next.context, step)
        step++
        force = false
        entering = false
      }
    })

    /**
     * Buff (#1145): a long chat continued after a pause is read again in full. Asked first, the
     * person may have it shortened: one request makes the model call the pruning plugin's
     * `compress`, and the new message follows the shortened history.
     */
    const shortenLongChat = Effect.fn("SessionRunner.shortenLongChat")(function* (sessionID: SessionSchema.ID) {
      const session = yield* store.get(sessionID)
      if (!session || session.parentID) return
      const entries = yield* config.entries()
      if (!(yield* BuffLongChatGate.due({ entries, messages: yield* store.context(sessionID) }))) return
      // #1157: «больше не спрашивать» — запомненный ответ применяется без вопроса.
      const remembered = yield* BuffLongChatGate.remembered({ entries, kv, sessionID })
      if (remembered === BuffLongChat.CONTINUE) return
      const loaded = yield* prepareContext(sessionID).pipe(Effect.flatMap(context.load))
      if (loaded.model.ref.providerID === ClaudeHistory.PROVIDER) return
      if (!loaded.tools.definitions.some((tool) => tool.name === BuffDcpForced.TOOL)) return
      const shorten = remembered === BuffLongChat.COMPRESS || (yield* BuffLongChatGate.ask({ forms, kv, config, sessionID }))
      if (shorten) yield* runStep(loaded, 1, true)
    })

    const prepareContext = Effect.fn("SessionRunner.prepareContext")(function* (sessionID: SessionSchema.ID) {
      const selected = yield* context.select(sessionID)
      // A blocked initial instruction baseline must leave admitted input pending.
      yield* InstructionState.prepare(db, bus, selected.instructions, sessionID)
      return selected
    })

    /** Owns logical Step policy; each attempt owns its streaming, tools, and durable settlement. */
    const runStep = Effect.fn("SessionRunner.runStep")(function* (
      first: SessionContext.Loaded,
      step: number,
      // Buff (#1145): only the compression the person asked for, then back to the waiting message.
      shortenOnly = false,
    ) {
      const sessionID = first.session.id
      let assistantMessageID = SessionMessage.ID.create()
      const retry = yield* SessionRunnerRetry.make(bus, sessionID)
      let initial: SessionContext.Loaded | undefined = first
      let recoverOverflow = true
      let recoverContinuation = true
      const settings = (yield* config.entries()).flatMap((entry) => (entry.type === "document" ? [entry.info] : []))
      const repeatLimit = BuffRepeatGuard.limit(settings)
      // Buff (#1142): the request that made the model compress failed — the summary takes over.
      let compressionFailed = false
      while (true) {
        // Reuse boundary preparation once; retries refresh context without delivering more input.
        const loaded = initial ?? (yield* prepareContext(sessionID).pipe(Effect.flatMap(context.load)))
        initial = undefined
        const compactionInput = {
          context: loaded,
          prepare: context.request.compaction,
        }
        // Buff (#1174): Claude Code keeps and compacts its own context, and counts its own steps.
        const claude = loaded.model.ref.providerID === ClaudeHistory.PROVIDER
        // Чат разбудила отметка о фоновой задаче, а Claude Code продолжать не стал: шага нет.
        if (claude && (yield* claudeTurn.idle(loaded))) return false
        const overflowing = claude
          ? undefined
          : compaction.requiredBy({ messages: loaded.messages, resolved: loaded.model, context: loaded })
        // Buff (#1142): a filled window is first compressed by the pruning plugin, through the model;
        // pictures over the request's budget are not something it can shrink.
        const backstop = shortenOnly
          ? "compress"
          : overflowing === undefined
            ? undefined
            : overflowing === "pictures" || compressionFailed
              ? "summarise"
              : BuffDcpForced.decide(
                  loaded.messages,
                  loaded.tools.definitions.map((tool) => tool.name),
                )
        if (backstop === "summarise") {
          const result = yield* compaction.compact(compactionInput)
          if (result.status !== "completed") return yield* new StepFailedError({ error: result.error })
          if (result.recoveredOverflow) recoverOverflow = false
          assistantMessageID = SessionMessage.ID.create()
          continue
        }
        const stepLimitReached = !claude && loaded.agent.info.steps !== undefined && step >= loaded.agent.info.steps
        // Buff (#1184): one call repeated with one result — the model is told, then the turn ends.
        const repeating = claude || stepLimitReached ? "none" : BuffRepeatGuard.decide(loaded.messages, repeatLimit)
        const withoutTools = stepLimitReached || repeating === "stop"
        const compress = backstop === "compress" && !withoutTools
        const transcript = SessionModelRequest.baseTranscript({
          agent: loaded.agent.info,
          model: loaded.model,
          tools: loaded.tools,
          initial: loaded.initial,
          opening: loaded.opening,
          messages: loaded.messages,
        })
        const prepared = yield* context.request.primary({
          session: loaded.session,
          messageID: assistantMessageID,
          agent: loaded.agent.id,
          model: loaded.model,
          tools: loaded.tools,
          system: transcript.system,
          opening: transcript.opening,
          messages: stepLimitReached
            ? [...transcript.messages, Message.assistant(MAX_STEPS_PROMPT)]
            : repeating === "stop"
              ? [...transcript.messages, Message.assistant(BuffRepeatGuard.STOP_PROMPT)]
              : repeating === "hint"
                ? [...transcript.messages, Message.user(BuffRepeatGuard.hint(BuffRepeatGuard.run(loaded.messages)))]
                : transcript.messages,
          // Keep tool definitions on the final Step to preserve the provider's cached prefix.
          toolChoice: withoutTools ? "none" : compress ? ToolChoice.named(BuffDcpForced.TOOL) : undefined,
          omitMedia: BuffAttachment.omittedMedia(loaded.messages),
          webSocket: "session",
        })
        // Buff (#1301): thinking past the level's budget is closed with what has been thought.
        const thinkingBudget = claude
          ? 0
          : BuffThinkingBudget.tokens(
              settings.map((info) => info.thinking_budget),
              loaded.model.ref,
            )
        const attempted = yield* steps.attempt({
          isLocationClosed: lifecycle.isClosed,
          sessionID,
          assistantMessageID,
          agent: loaded.agent.id,
          model: loaded.model,
          prepared,
          engine: claude
            ? claudeTurn.engine({
                context: loaded,
                agent: loaded.agent.id,
                messageID: assistantMessageID,
                attachments: prepared.attachments,
                metadataKey: loaded.model.model.route.providerMetadataKey ?? loaded.model.model.provider,
              })
            : undefined,
          budget:
            thinkingBudget > 0
              ? { tokens: thinkingBudget, close: closeThinking({ loaded, prepared, tokens: thinkingBudget }) }
              : undefined,
          retry: (cause, error, proposed) =>
            retry.decide({
              cause,
              error,
              agent: loaded.agent.id,
              model: loaded.model.ref,
              hook: prepared.retry,
              retry: proposed,
            }),
          recoverContinuation,
          recoverOverflow: (message) =>
            recoverOverflow && compaction.enabled()
              ? compaction
                  // Buff (#1154): the provider's own count sizes the retelling to its tokenizer.
                  .compact({ ...compactionInput, overflow: true, measured: SessionCompaction.overflowTokens(message) })
                  .pipe(Effect.map((result) => result.status === "completed"))
              : Effect.succeed(false),
        }).pipe(
          // A provider may refuse a named tool (with thinking on, for one): not the turn's failure.
          Effect.catchTag("Session.StepFailedError", (error) =>
            compress ? Effect.succeed(undefined) : Effect.fail(error),
          ),
        )
        if (attempted === undefined) {
          if (shortenOnly) return false
          compressionFailed = true
          assistantMessageID = SessionMessage.ID.create()
          continue
        }
        const outcome = attempted
        const completed = yield* SessionStep.Outcome.$match(outcome, {
          Completed: (outcome) => Effect.succeed(outcome.needsContinuation),
          Retry: (outcome) =>
            retry.wait({
              decision: outcome.decision,
              error: outcome.error,
              assistantMessageID,
            }),
          Continue: Effect.fnUntraced(function* (outcome) {
            yield* retry.wait({
              decision: outcome.decision,
              error: outcome.error,
              assistantMessageID,
            })
            yield* bus.publish(SessionEvent.Synthetic, { sessionID, text: CONTINUE_AFTER_INCOMPLETE_STREAM })
            assistantMessageID = SessionMessage.ID.create()
          }),
          Compacted: Effect.fnUntraced(function* () {
            recoverOverflow = false
            assistantMessageID = SessionMessage.ID.create()
          }),
          RecoverFull: Effect.fnUntraced(function* () {
            recoverContinuation = false
          }),
        })
        // Buff (#1262): the model meant to write to memory and ended with words alone — asked once to do it.
        if (
          completed === false &&
          !shortenOnly &&
          !claude &&
          !withoutTools &&
          !loaded.session.parentID &&
          BuffMemoryUnsaved.ruled(prepared.request.system) &&
          BuffMemoryUnsaved.due(yield* store.context(sessionID))
        ) {
          yield* bus.publish(SessionEvent.Synthetic, { sessionID, text: BuffMemoryUnsaved.REMINDER })
          return true
        }
        if (completed !== undefined) return shortenOnly ? false : completed
      }
    })

    /**
     * Buff (#1301): the same request once more, at a lower level and with the thoughts already made. The transcript's
     * own bytes stay as they were, so the provider's cached prefix serves it. A level the model cannot be resolved at
     * leaves its own: the thoughts alone already close the step.
     */
    const closeThinking =
      (input: { loaded: SessionContext.Loaded; prepared: SessionModelRequest.Prepared; tokens: number }) =>
      (level: BuffThinkingBudget.Close, thoughts: string) =>
        Effect.gen(function* () {
          const { request, options } = input.prepared
          yield* Effect.logInfo("thinking budget spent", {
            sessionID: input.loaded.session.id,
            model: input.loaded.model.ref.id,
            variant: input.loaded.model.ref.variant,
            tokens: input.tokens,
            closing: level,
          })
          const lower = yield* context.resolveModel(input.loaded.session, level).pipe(
            Effect.map((resolved) => resolved.model),
            Effect.orElseSucceed(() => request.model),
          )
          // A plugin's hook may have sent this request to another address: the closing one follows it.
          const baseURL = request.model.route.endpoint.baseURL
          const model =
            baseURL === lower.route.endpoint.baseURL
              ? lower
              : LanguageModel.update(lower, { route: lower.route.with({ endpoint: { baseURL } }) })
          return {
            request: LLMRequest.update(request, {
              model,
              messages: [...request.messages, Message.user(BuffThinkingBudget.note(thoughts))],
            }),
            // The stopped answer still holds the session's socket: this one goes over HTTP.
            options: options.http ? { http: options.http } : {},
          }
        })

    const settleStaleCompactions = Effect.fn("SessionRunner.settleStaleCompactions")(function* (
      sessionID: SessionSchema.ID,
    ) {
      // A process death skips compaction finalizers. Include orphans behind a
      // completed checkpoint, and settle newest first to match event projection.
      const rows = yield* db
        .select()
        .from(SessionMessageTable)
        .where(
          and(
            eq(SessionMessageTable.session_id, sessionID),
            eq(SessionMessageTable.type, "compaction"),
            sql`json_extract(${SessionMessageTable.data}, '$.status') = 'running'`,
          ),
        )
        .orderBy(desc(SessionMessageTable.seq))
        .all()
        .pipe(Effect.orDie)
      for (const row of rows) {
        const message = yield* SessionHistory.decodeMessageRow(row)
        if (message.type !== "compaction") continue
        yield* bus.publish(SessionEvent.Compaction.Failed, {
          sessionID,
          reason: message.reason,
          inputID: message.id,
          error: { type: "compaction.interrupted", message: "Compaction was interrupted" },
        })
      }
    })

    const settleStaleToolCalls = Effect.fn("SessionRunner.settleStaleToolCalls")(function* (
      sessionID: SessionSchema.ID,
    ) {
      for (const message of yield* store.context(sessionID)) {
        if (message.type !== "assistant") continue
        for (const tool of message.content) {
          if (tool.type !== "tool" || (tool.state.status !== "streaming" && tool.state.status !== "running")) continue
          const metadata = tool.state.status === "running" ? tool.state.metadata : undefined
          const childID =
            tool.name === "subagent" && typeof metadata?.sessionID === "string" ? metadata.sessionID : undefined
          yield* bus.publish(SessionEvent.Tool.Failed, {
            sessionID,
            assistantMessageID: message.id,
            id: tool.id,
            error: {
              type: "aborted",
              message: `Tool execution interrupted: ${tool.name}${childID ? ` (sessionID: ${childID})` : ""}`,
            },
            ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
            executed: tool.executed === true,
          })
        }
      }
    })

    return Service.of({ drain })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Bus.node,
    LocationLifecycle.node,
    llmClient,
    SessionContext.node,
    SessionModelTransport.node,
    SessionStore.node,
    SessionCompaction.node,
    Plugin.node,
    SessionTitle.node,
    Config.node,
    Form.node,
    KV.node,
    Snapshot.node,
    ToolOutput.node,
    Database.node,
    ClaudeTurn.node,
  ],
})

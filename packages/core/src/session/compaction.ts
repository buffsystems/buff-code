export * as SessionCompaction from "./compaction.js"

import { BuffAttachment } from "@opencode/schema/buff-attachment"
import {
  AIError,
  InvalidProviderOutputError,
  UnknownProviderError,
  isContextOverflowFailure,
  LLMClient,
  LLMEvent,
  LLMRequest,
  Message,
  type ContentPart,
  type Usage,
} from "@opencode/ai"
import type { StreamOptions } from "@opencode/ai/route"
import type { SessionCompactionResult } from "@opencode/plugin/effect/session"
import { SessionError } from "@opencode/schema/session-error"
import { Context, DateTime, Effect, Layer, Stream } from "effect"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { Image } from "../image.js"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { llmClient } from "../effect/app-node-platform.js"
import { SessionEvent } from "./event.js"
import type { SessionContext } from "./context.js"
import { SessionHistory } from "./history.js"
import { SessionMessage } from "./message.js"
import { SessionCompactionFit } from "./compaction-fit.js"
import { SessionModelRequest } from "./model-request.js"
import { SessionProviderContext } from "./provider-context.js"
import type { SessionRunnerModel } from "./runner/model.js"
import { SessionRunnerRetry } from "./runner/retry.js"
import { SessionSchema } from "./schema.js"
import { toSessionError } from "./to-session-error.js"
import { Token } from "../util/token.js"
import { SessionUsage } from "./usage.js"
import { State } from "../state.js"
import { toLLMMessages } from "./runner/to-llm-message.js"
import type { AgentNotFoundError } from "./error.js"
import type { Instructions } from "../instructions/index.js"
import scopeText from "./prompts/compaction-scope.md" with { type: "text" }

const DEFAULT_BUFFER = 20_000
const DEFAULT_KEEP_TOKENS = 15_000
const OUTPUT_TOKEN_MAX = 32_000
const TOOL_OUTPUT_MAX_CHARS = 2_000
const IMAGE_TOKEN_ESTIMATE = 1_500
const PDF_TOKEN_ESTIMATE = 2_000
/** Buff (#1154): the share of the window a fitted retelling may fill — an estimate is not the provider's count. */
const FIT_SHARE = 0.95
/** Buff (#1154): how many times a retelling refused as too long is planned again by the provider's count. */
const FIT_ROUNDS = 3
const SUMMARY_TEMPLATE = `You MUST use this format for your response (you may omit sections that aren't applicable). Do not include the <template> tags in your response.
<template>
## Objective
- [one or two brief sentences describing what the user is trying to accomplish]

## Requirements
- [constraints, preferences, requirements, and scope boundaries stated by the user, or "(none)"]

## Decisions
- [decisions already made and why, or "(none)"]

## Work State
Break the objective into smaller goals and report which are completed, which are being worked on, and which are blocked.
### Completed
- [goals that have been completed; otherwise "(none)"]

### Active
- [goals currently being worked on; otherwise "(none)"]

### Blocked
- [anything blocking progress, and why; otherwise "(none)"]

## Next Move
1. [ordered list of next actions, or "(none)"]

## Relevant Files
List the files and directories, other than the current working directory, that another agent would need to open to continue this work. Include at most 15, most important first. Do not list every file that was read or changed. Include paths outside the current working directory when relevant. If none, write "(none)".
- \`[file or directory path]\`: [brief reason it matters]

## Important Context
- [facts the next agent cannot continue without and cannot easily find on its own; or "(none)"]
</template>`

const SUMMARY_RULES = `Rules:
- Keep each section concise. Use terse, single-line bullets, not prose paragraphs or nested lists.
- Prefer short references over detailed restatement. It is fine to leave out information the next agent can recover from the code or the files listed above.
- Preserve exact file paths, symbols, commands, error strings, URLs, and identifiers.
- Carry forward only user questions or requests that remain unanswered or require further action. Do not repeat ones that newer history has answered or resolved. Preserve exact wording when carrying one forward.
- Preserve consequential workflow state, including whether changes are uncommitted, committed, pushed, under review, or merged.
- Do not mention the summary process or that context was compacted.`

const SUMMARY_HEADINGS = SUMMARY_TEMPLATE.split("\n").filter((line) => line.startsWith("##"))
const LEGACY_HEADING = "## Additional Context"

export type Settings = {
  auto: boolean
  buffer: number
  tokens: number
  /** Buff (#1127): share of the window, in percent, at which automatic compaction starts; 100 — no such ceiling. */
  percent: number
}

export type NativeInput = {
  readonly request: LLMRequest
  readonly options: StreamOptions
  /** Whole, real user messages within the retained-token allowance, for checkpoint-only mechanisms. */
  readonly retained: Effect.Effect<ReadonlyArray<Message>>
}

export type NativeResult = {
  readonly replacement: ReadonlyArray<Message>
  readonly usage?: Usage
}

/** Returns the provider's replacement window, or `undefined` when this strategy has no mechanism for the route. */
export type NativeStrategy = (input: NativeInput) => Effect.Effect<NativeResult, AIError> | undefined

export type Editor = {
  configure: (settings: Partial<Settings>) => void
  /** Later registrations take precedence. */
  native: (strategy: NativeStrategy) => void
}

export type AutoInput = {
  readonly context: SessionContext.Loaded
  readonly prepare: SessionModelRequest.Interface["compaction"]
  /** Known overflow must recover from durable history, not submit the overflowing native window again. */
  readonly overflow?: boolean
  /** Buff (#1154): the tokens the provider counted in the current context when it refused it as too long. */
  readonly measured?: number
}

type RequiredInput = {
  readonly messages: readonly SessionMessage.Info[]
  readonly resolved: SessionRunnerModel.Resolved
  readonly context: SessionContext.Loaded
}

export type ManualInput = {
  readonly session: SessionSchema.Info
  readonly messages: readonly SessionMessage.Info[]
  readonly inputID: SessionMessage.ID
  readonly started?: boolean
  /** Empty compaction controls do not preflight model or instruction availability. */
  readonly resolveContext: (
    session: SessionSchema.Info,
  ) => Effect.Effect<
    SessionContext.Loaded & { readonly instructionUpdate: string },
    SessionRunnerModel.Error | AgentNotFoundError | Instructions.InitializationBlocked
  >
  readonly prepare: SessionModelRequest.Interface["compaction"]
}

type ExecuteInput = AutoInput & {
  readonly reason: SessionMessage.Compaction["reason"]
  readonly inputID?: SessionMessage.ID
  readonly started?: boolean
  readonly instructionUpdate?: string
}

export type Outcome =
  | (Pick<SessionMessage.CompactionCompleted, "status"> & {
      /** Consumes the logical step's one overflow rebuild even when the native attempt overflowed first. */
      readonly recoveredOverflow?: boolean
    })
  | Pick<SessionMessage.CompactionFailed, "status" | "error">

export interface Interface extends State.Transformable<Editor> {
  readonly enabled: () => boolean
  readonly required: (input: RequiredInput) => boolean
  /** Buff (#1142): what asks for compaction — the window filling up, or pictures over the request's budget. */
  readonly requiredBy: (input: RequiredInput) => "window" | "pictures" | undefined
  readonly compact: (input: AutoInput) => Effect.Effect<Outcome>
  readonly compactManual: (input: ManualInput) => Effect.Effect<Outcome>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionCompaction") {}

const hasInputUsage = (message: SessionMessage.Info) =>
  message.type === "assistant" &&
  !message.error &&
  message.tokens !== undefined &&
  message.tokens.input + message.tokens.cache.read + message.tokens.cache.write > 0

/**
 * Buff (#1142): the pictures of the history no longer fit one request. Compaction then makes room,
 * so no picture already in the chat is taken out or rewritten. Pictures the model has not seen yet
 * (read after its last answer) would be lost to the summary and read again; when they alone are
 * over the budget, compaction cannot help and the request guard decides.
 */
const picturesOverBudget = (input: RequiredInput, budget: number) => {
  const bytes = (messages: readonly SessionMessage.Info[]) =>
    SessionModelRequest.imageBytes(
      SessionModelRequest.unsupportedParts(toLLMMessages(messages, input.resolved.ref), input.resolved.capabilities),
    )
  if (bytes(input.messages) <= budget) return false
  const answered = input.messages.findLastIndex(hasInputUsage)
  return answered >= 0 && bytes(input.messages.slice(answered)) <= budget
}

export const estimateTokens = (input: RequiredInput) => {
  const index = input.messages.findLastIndex(hasInputUsage)
  const last = input.messages[index]
  // Keep the anchor's local tool results: they are not covered by its provider usage.
  const added = SessionModelRequest.unsupportedParts(
    toLLMMessages(input.messages.slice(Math.max(0, index)), input.resolved.ref),
    input.resolved.capabilities,
  )
    .filter((message) => message.role !== "assistant" || message.id !== last?.id)
    .reduce((sum, message) => sum + message.content.reduce((sum, part) => sum + estimatePart(part), 0), 0)
  if (last?.type === "assistant" && last.tokens)
    return (
      added +
      last.tokens.input +
      last.tokens.cache.read +
      last.tokens.cache.write +
      last.tokens.output +
      last.tokens.reasoning
    )
  return added + fixedTokens(input.context, input.resolved)
}

/** What every request carries besides the history: the system prompt, instructions and tool definitions. */
const fixedTokens = (context: SessionContext.Loaded, model: SessionRunnerModel.Resolved) => {
  const transcript = SessionModelRequest.baseTranscript({
    agent: context.agent.info,
    model,
    tools: context.tools,
    initial: context.initial,
    messages: [],
  })
  return (
    // Buff (#1137): instruction files and memory ride in the first user message.
    Token.estimate(context.opening ?? "") +
    transcript.system.reduce((sum, part) => sum + Token.estimate(part.text), 0) +
    context.tools.definitions.reduce(
      (sum, tool) => sum + Token.estimate(tool.name + tool.description + JSON.stringify(tool.inputSchema)),
      0,
    )
  )
}

const weighMessage = (message: SessionMessage.Info, model: SessionRunnerModel.Resolved) =>
  SessionModelRequest.unsupportedParts(toLLMMessages([message], model.ref), model.capabilities).reduce(
    (sum, item) => sum + item.content.reduce((sum, part) => sum + estimatePart(part), 0),
    0,
  )

const estimateMedia = (mime: string) => {
  const type = mime.toLowerCase()
  return type.startsWith("image/") ? IMAGE_TOKEN_ESTIMATE : type === "application/pdf" ? PDF_TOKEN_ESTIMATE : 0
}

const estimatePart = (part: ContentPart): number => {
  // Encrypted checkpoints have no locally measurable token size.
  if (part.type === "compaction") return Token.estimate(part.text ?? "")
  if (part.type === "effort") return 0
  if (part.type === "text" || part.type === "reasoning") return Token.estimate(part.text)
  if (part.type === "media") return estimateMedia(part.mediaType)
  if (part.type === "tool-call") return Token.estimate(part.name + (JSON.stringify(part.input) ?? ""))
  if (part.result.type === "content")
    return part.result.value.reduce(
      (sum, content) => sum + (content.type === "text" ? estimateResult(content.text) : estimateMedia(content.mime)),
      0,
    )
  return estimateResult(
    typeof part.result.value === "string" ? part.result.value : (JSON.stringify(part.result.value) ?? ""),
  )
}

/**
 * Buff (#1154): tool results are often dumps of numbers, and many tokenizers make a token of every
 * digit. Four characters a token undercounted such a dump threefold: the backstop stayed silent
 * and the request overflowed the window. Counting a digit as a token errs on the early side.
 */
const estimateResult = (text: string) => {
  const digits = text.match(/\d/g)?.length ?? 0
  return digits + Token.estimate(text.replace(/\d/g, ""))
}

const OVERFLOW_COUNTS = [
  /prompt contains ([\d,]+) (?:input )?tokens/i,
  /prompt is too long: ([\d,]+) tokens/i,
  /input \(([\d,]+) tokens\) is longer than/i,
  /prompt has ([\d,]+) tokens?, but/i,
]

/** Buff (#1154): how many tokens the provider counted in a request it refused as too long, if it says. */
export const overflowTokens = (message: string) => {
  const found = OVERFLOW_COUNTS.map((pattern) => pattern.exec(message)?.[1]).find((value) => value !== undefined)
  return found === undefined ? undefined : Number(found.replaceAll(",", ""))
}

/** Keep whole, real user messages, never synthetic guidance or half an attachment/tool exchange. */
export const retainUsers = (
  messages: readonly SessionMessage.Info[],
  model: Pick<SessionRunnerModel.Resolved, "ref" | "capabilities">,
  keepTokens: number,
  pictureBudget?: number,
) => {
  const users = SessionModelRequest.boundImages(
    SessionModelRequest.unsupportedParts(
      toLLMMessages(
        messages.filter((message) => message.type === "user").map((message) => ({ ...message, skills: undefined })),
        model.ref,
      ),
      model.capabilities,
    ),
    pictureBudget,
  )
  let tokens = 0
  let start = users.length
  for (let index = users.length - 1; index >= 0; index--) {
    const size = users[index].content.reduce((sum, part) => sum + estimatePart(part), 0)
    if (tokens + size > keepTokens) break
    tokens += size
    start = index
  }
  return users.slice(start)
}

export const truncateToolOutput = (value: string) => {
  if (value.length <= TOOL_OUTPUT_MAX_CHARS) return value
  let end = 0
  for (let count = 0; count < TOOL_OUTPUT_MAX_CHARS && end < value.length; count++) {
    const code = value.charCodeAt(end)
    end +=
      code >= 0xd800 && code <= 0xdbff && value.charCodeAt(end + 1) >= 0xdc00 && value.charCodeAt(end + 1) <= 0xdfff
        ? 2
        : 1
  }
  if (end === value.length) return value
  return `${value.slice(0, end)}\n[truncated]`
}

export const serializeToolContent = (content: SessionMessage.ToolStateCompleted["content"]) =>
  content
    .map((item) =>
      item.type === "text" ? item.text : `[Attached ${item.mime}${item.name === undefined ? "" : `: ${item.name}`}]`,
    )
    .join("\n")

type Shorten = (value: string) => string

/**
 * Buff (#1142): the retained tail keeps the newest tool results whole while they fit the tail
 * allowance, and cuts only the older ones. A tail whose every result is cut makes the model read
 * the same files again right after compaction.
 */
const wholeWhileFits = (allowance: number): Shorten => {
  let left = allowance
  return (value) => {
    if (value.length <= TOOL_OUTPUT_MAX_CHARS) return value
    const size = Token.estimate(value)
    if (size > left) return truncateToolOutput(value)
    left -= size
    return value
  }
}

const serializeRecentMessage = (message: SessionMessage.Info, shorten: Shorten = truncateToolOutput) => {
  // Checkpoints and instruction updates are handled outside the serialized tail.
  if (message.type === "compaction" || message.type === "system") return ""
  if (message.type === "user") {
    const files =
      message.files?.map(
        (file) =>
          `[Attached ${file.mime}: ${file.name ?? (file.source.type === "uri" ? file.source.uri : "inline attachment")}]`,
      ) ?? []
    const skills =
      message.skills?.flatMap((skill) =>
        skill.text === undefined ? [] : [`[Skill activated: ${skill.name}]\n${skill.text}`],
      ) ?? []
    return [...skills, `[User]: ${message.text}`, ...files].join("\n")
  }
  if (message.type === "location-switched")
    return `[User]: The working directory has been changed to ${message.location.directory}.`
  if (message.type === "assistant") {
    // Newest part first, so the allowance goes to the latest results; the text keeps its order.
    return message.content
      .toReversed()
      .map((part) => {
        if (part.type === "text") return [`[Assistant]: ${part.text}`]
        if (part.type === "reasoning") return part.text ? [`[Assistant reasoning]: ${part.text}`] : []
        const input = typeof part.state.input === "string" ? part.state.input : JSON.stringify(part.state.input)
        if (part.state.status === "completed")
          return [
            `[Assistant tool call]: ${part.name}(${input})`,
            `[Tool result]: ${shorten(serializeToolContent(part.state.content))}`,
          ]
        if (part.state.status === "error")
          return [`[Assistant tool call]: ${part.name}(${input})`, `[Tool error]: ${part.state.error.message}`]
        return [`[Assistant tool call]: ${part.name}(${input})`]
      })
      .toReversed()
      .flat()
      .join("\n")
  }
  if (message.type === "synthetic") return `[Synthetic context]: ${message.text}`
  if (message.type === "skill") return `[Skill activated: ${message.name}]\n${message.text}`
  if (message.type === "shell")
    return message.metadata?.background === true
      ? ""
      : `[Shell]: ${message.command}\n${shorten(message.output?.output ?? "")}`
  return ""
}

export const splitHistory = (messages: readonly SessionMessage.Info[], keepTokens: number) => {
  const tailStart = findTailStart(messages, keepTokens)
  if (tailStart === undefined) return
  const shorten = wholeWhileFits(keepTokens)
  return {
    messages: messages.slice(0, tailStart),
    recent: messages
      .slice(tailStart)
      .toReversed()
      .map((message) => serializeRecentMessage(message, shorten))
      .toReversed()
      .filter(Boolean)
      .join("\n\n"),
  }
}

const findTailStart = (messages: readonly SessionMessage.Info[], keepTokens: number) => {
  const conversation = messages.flatMap((message, index) => {
    const text = serializeRecentMessage(message)
    return text ? [{ message, text, index }] : []
  })
  if (conversation.length === 0) return undefined

  // Keep at least the newest entry, even if it exceeds the allowance.
  let total = 0
  let start = conversation.length
  for (let index = conversation.length - 1; index >= 0; index--) {
    const next = total + Token.estimate(conversation[index].text)
    if (start < conversation.length && next > keepTokens) break
    total = next
    start = index
  }

  // Start at a user boundary so an assistant's tool calls and results stay together.
  while (start > 0 && conversation[start].message.type !== "user") start--
  if (start > 0) return conversation[start].index

  // If everything fits, retain only the latest exchange to leave an older prefix to summarize.
  const latestUser = conversation.findLastIndex((item) => item.message.type === "user")
  if (latestUser > 0) return conversation[latestUser].index

  const previousSummary = messages.findLast(
    (message): message is SessionMessage.CompactionCompleted =>
      message.type === "compaction" && message.status === "completed",
  )
  // Without an older retained tail to summarize, summarize everything and retain nothing.
  return previousSummary?.recent ? conversation[0].index : messages.length
}

/** The model's window, narrowed by the session's own cap (#835) — never widened by it. */
const windowOf = (model: SessionRunnerModel.Resolved, session: SessionSchema.Info) => {
  const cap = session.limit?.context
  return cap && cap > 0 && model.limit.context > 0 ? Math.min(model.limit.context, cap) : model.limit.context
}

/**
 * Buff (#1154): how a retelling is sized to the window. `parts` plans the history in parts that fit
 * with room for the summary; `ratio` says how far the estimate falls short of the provider's
 * tokenizer — 1 until the provider has counted an overflow itself — and the budget shrinks by it.
 */
const fitting = (
  input: { readonly context: SessionContext.Loaded; readonly measured?: number; readonly instructionUpdate?: string },
  legacy: boolean,
) => {
  const model = input.context.model
  const window = windowOf(model, input.context.session)
  const weigh = (message: SessionMessage.Info) => weighMessage(message, model)
  const fixed = fixedTokens(input.context, model)
  const overhead = fixed + Token.estimate(buildPrompt(true, legacy) + (input.instructionUpdate ?? ""))
  const estimated = input.context.messages.reduce((sum, message) => sum + weigh(message), fixed)
  const output = Math.min(model.limit.output, OUTPUT_TOKEN_MAX)
  return {
    ratio: input.measured && estimated > 0 ? Math.max(1, input.measured / estimated) : 1,
    /** The estimate of a retelling request for these messages. */
    size: (messages: readonly SessionMessage.Info[]) =>
      messages.reduce((sum, message) => sum + weigh(message), overhead),
    parts: (messages: readonly SessionMessage.Info[], ratio: number) => {
      if (window <= 0) return [messages]
      const budget =
        Math.floor(((Math.min(window, model.limit.input ?? window) - output) * FIT_SHARE) / ratio) - overhead
      return SessionCompactionFit.plan(messages, weigh, budget, budget - Math.ceil(output / ratio))
    },
  }
}

/** The summary of the parts already retold, as the next part's request reads it. */
const checkpoint = (input: { readonly reason: SessionMessage.Compaction["reason"] }, summary: string) =>
  SessionMessage.CompactionCompleted.make({
    id: SessionMessage.ID.create(),
    type: "compaction",
    status: "completed",
    reason: input.reason,
    summary,
    recent: "",
    time: { created: DateTime.makeUnsafe(0) },
  })

export const buildPrompt = (update: boolean, legacy = false) => {
  const shared = [
    // Buff (#1137): что в сводку не идёт — в шаблоне `prompts/compaction-scope.md`.
    scopeText.trim(),
    SUMMARY_TEMPLATE,
    SUMMARY_RULES,
    "Do not continue the task or call tools.",
    "Return only the structured summary in the requested format. Do not include a preamble, explanation, or other commentary.",
  ]
  if (update) {
    return [
      "Update the existing checkpoint in the conversation above into one consolidated summary.",
      ...(legacy
        ? [
            "The existing checkpoint was written with an earlier format that recorded far more detail than this one asks for. Rewrite it at the level of detail described below rather than carrying its detail forward. Keep its requirements, decisions, and open questions; they came from earlier conversation with the user.",
          ]
        : []),
      "Newer history always takes precedence over the existing checkpoint. Preserve previous information unless newer history clearly contradicts, supersedes, resolves, or makes it stale. If something is no longer relevant to continuing the work, you may remove it.",
      "Incorporate newer requirements, decisions, progress, and context. Reconcile Work State and Next Move: move completed work out of Active, remove resolved blockers and answered questions, and preserve unresolved or pending work.",
      "Return only the updated Markdown sections. Do not reproduce the `<conversation-checkpoint>`, `<summary>`, or `<recent-context>` wrapper tags from the previous checkpoint.",
      ...shared,
    ].join("\n\n")
  }
  return [
    "You MUST summarize the conversation above into a structured summary that will be given to another agent to resume the work.",
    ...shared,
  ].join("\n\n")
}

const hasSummarySection = (summary: string) =>
  summary.split("\n").some((line) => SUMMARY_HEADINGS.includes(line.trim()))

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const llm = yield* LLMClient.Service
    const db = (yield* Database.Service).db
    const image = yield* Image.Service

    const state = State.create<Settings & { readonly native: NativeStrategy[] }, Editor>({
      name: "session-compaction",
      initial: () => ({ auto: true, buffer: DEFAULT_BUFFER, tokens: DEFAULT_KEEP_TOKENS, percent: 100, native: [] }),
      editor: (editor) => ({
        configure: (settings) => {
          if (settings.auto !== undefined) editor.auto = settings.auto
          if (settings.buffer !== undefined) editor.buffer = settings.buffer
          if (settings.tokens !== undefined) editor.tokens = settings.tokens
          if (settings.percent !== undefined) editor.percent = settings.percent
        },
        native: (strategy) => {
          editor.native.push(strategy)
        },
      }),
    })
    const failed = Effect.fnUntraced(function* (input: SessionEvent.Compaction.Failed["data"]) {
      yield* bus.publish(SessionEvent.Compaction.Failed, input)
      return { status: "failed" as const, error: input.error }
    })
    const started = (input: ExecuteInput, recent: string) =>
      input.started
        ? Effect.void
        : bus.publish(SessionEvent.Compaction.Started, {
            sessionID: input.context.session.id,
            reason: input.reason,
            recent,
            inputID: input.inputID,
          })
    const supplied = Effect.fn("SessionCompaction.supplied")(function* (
      input: ExecuteInput,
      result: SessionCompactionResult,
      recent: string,
    ) {
      const context = input.context
      const usage = result.tokens
        ? { tokens: result.tokens, cost: SessionUsage.calculateCost(context.model.cost, result.tokens) }
        : undefined
      if (usage)
        yield* bus.publish(SessionEvent.UsageRecorded, {
          sessionID: context.session.id,
          source: "compaction",
          ...usage,
        })
      yield* bus.publish(
        SessionEvent.Compaction.Ended,
        {
          sessionID: context.session.id,
          reason: input.reason,
          model: context.model.ref,
          providerState: result.providerState,
          text: result.summary,
          recent,
          ...usage,
        },
        { metadata: result.metadata },
      )
      return { status: "completed" as const }
    })
    // Manual controls settle through the inbox; only automatic work needs a durable interruption record.
    const interrupted = (input: ExecuteInput) =>
      input.reason === "auto"
        ? failed({
            sessionID: input.context.session.id,
            reason: input.reason,
            inputID: input.inputID,
            error: { type: "compaction.interrupted", message: "Compaction was interrupted" },
          }).pipe(Effect.asVoid)
        : Effect.void
    const compactionRequest = (
      input: ExecuteInput,
      messages: readonly SessionMessage.Info[],
      webSocket?: "session",
    ) => {
      const context = input.context
      const transcript = SessionModelRequest.baseTranscript({
        agent: context.agent.info,
        model: context.model,
        tools: context.tools,
        initial: context.initial,
        opening: context.opening,
        messages,
      })
      return input.prepare({
        session: context.session,
        agent: context.agent.id,
        model: context.model,
        tools: context.tools,
        system: transcript.system,
        opening: transcript.opening,
        messages: [
          ...transcript.messages,
          ...(input.instructionUpdate ? [Message.system(input.instructionUpdate)] : []),
        ],
        omitMedia: BuffAttachment.omittedMedia(messages),
        webSocket,
      })
    }
    /** The durable transcript since the last local summary, re-expanding every native window. */
    const original = (sessionID: SessionSchema.ID) => SessionHistory.load(db, sessionID, "local").pipe(Effect.orDie)
    const recoverLocally = (input: ExecuteInput) =>
      original(input.context.session.id).pipe(
        Effect.flatMap((messages) => execute({ ...input, context: { ...input.context, messages } })),
      )
    const executeProvider = Effect.fn("SessionCompaction.executeProvider")(function* (input: ExecuteInput) {
      const context = input.context
      const reject = (message: string) =>
        failed({
          sessionID: context.session.id,
          reason: input.reason,
          inputID: input.inputID,
          error: { type: "provider.unsupported-operation", message },
        })
      const prepared = yield* compactionRequest(input, context.messages, "session")
      if (prepared.event.result) {
        yield* started(input, "")
        return yield* supplied(input, prepared.event.result, "")
      }
      const request = prepared.request
      const provenance = SessionProviderContext.provenance(context.model)
      if (!provenance) return yield* reject("Provider compaction requires a stable, configured endpoint")
      // History is selected before request hooks. Until that interface can select on the final route,
      // require routing in the catalog; never install a checkpoint that the next request would skip.
      if (
        !SessionProviderContext.compatible(
          provenance,
          SessionProviderContext.provenance({ model: request.model, ref: context.model.ref }),
        )
      )
        return yield* reject(
          "Provider compaction requires the endpoint in provider/model settings, not a model.request rewrite",
        )
      const native = state
        .get()
        .native.toReversed()
        .map((strategy) =>
          strategy({
            request,
            options: prepared.options,
            retained: Effect.all([original(context.session.id), image.requestBudget]).pipe(
              Effect.map(([messages, budget]) => retainUsers(messages, context.model, state.get().tokens, budget)),
            ),
          }),
        )
        .find((effect) => effect !== undefined)
      if (!native)
        return yield* reject(
          `No plugin provides native compaction for ${request.model.provider}/${request.model.route.id}`,
        )
      const transient = SessionRunnerRetry.transient(yield* SessionRunnerRetry.policy(context.session.id), {
        agent: context.agent.id,
        model: context.model.ref,
        hook: prepared.retry,
      })
      yield* started(input, "")
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          // Transient provider failures retry like any other request; only a known automatic overflow permits
          // local recovery, and nothing is installed until the provider returns a checkpoint.
          const result = yield* restore(native.pipe(transient))
          const usage = result.usage ? SessionUsage.record(result.usage, context.model.cost) : undefined
          if (usage)
            yield* bus.publish(SessionEvent.UsageRecorded, {
              sessionID: context.session.id,
              source: "compaction" as const,
              ...usage,
            })
          yield* bus.publish(SessionEvent.Compaction.Ended, {
            sessionID: context.session.id,
            reason: input.reason,
            model: context.model.ref,
            text: "",
            recent: "",
            providerContext: SessionProviderContext.encode(provenance, result.replacement),
            ...usage,
          })
          return { status: "completed" as const }
        }),
      ).pipe(
        Effect.onInterrupt(() => interrupted(input)),
        Effect.catchTag(
          "AI.Error",
          (cause): Effect.Effect<Outcome> =>
            input.reason === "auto" && isContextOverflowFailure(cause)
              ? recoverLocally({ ...input, started: true }).pipe(
                  Effect.map((result) =>
                    result.status === "completed" ? { ...result, recoveredOverflow: true } : result,
                  ),
                )
              : failed({
                  sessionID: context.session.id,
                  reason: input.reason,
                  inputID: input.inputID,
                  error: toSessionError(cause),
                }),
        ),
      )
    })
    const execute = Effect.fn("SessionCompaction.execute")(function* (input: ExecuteInput) {
      const context = input.context
      const history = splitHistory(context.messages, state.get().tokens)
      if (!history)
        return yield* failed({
          sessionID: context.session.id,
          reason: input.reason,
          error: { type: "compaction.unavailable", message: "Nothing to compact yet" },
          inputID: input.inputID,
        })
      yield* started(input, history.recent)

      const chunks: string[] = []
      let failure: SessionError.Error | undefined
      let usage: SessionUsage.Recorded | undefined
      let providerState: SessionMessage.ProviderState | undefined
      const recordUsage = Effect.suspend(() =>
        usage
          ? bus.publish(SessionEvent.UsageRecorded, {
              sessionID: context.session.id,
              source: "compaction",
              ...usage,
            })
          : Effect.void,
      )
      const previous = history.messages.findLast(
        (message): message is SessionMessage.CompactionCompleted =>
          message.type === "compaction" && message.status === "completed",
      )
      // Checkpoints from the previous template ran far longer than this one asks for; its catch-all heading identifies them.
      const legacy = previous?.summary.includes(LEGACY_HEADING) ?? false
      // Buff (#1154): retold in parts when the history no longer fits one request; a retelling the
      // provider still refuses as too long is planned again by the provider's own count of it.
      const fit = fitting(input, legacy)
      let ratio = fit.ratio
      let summary = ""
      for (let round = 0; round < FIT_ROUNDS; round++) {
        const parts = fit.parts(history.messages, ratio)
        let sent = 0
        summary = ""
        for (const [index, part] of parts.entries()) {
          const live = index === parts.length - 1
          const messages = index === 0 ? part : [checkpoint(input, summary), ...part]
          sent = fit.size(messages)
          const prepared = yield* compactionRequest(input, messages)
          if (index === 0 && prepared.event.result) return yield* supplied(input, prepared.event.result, history.recent)
          // Hooks see the transcript alone; the summary prompt is appended after they run.
          const first = LLMRequest.update(prepared.request, {
            messages: [
              ...prepared.request.messages,
              Message.user(buildPrompt(index > 0 || previous !== undefined, index === 0 && legacy)),
            ],
          })
          // Both requests share the retry allowance; rejected output never enters the reminder request.
          const transient = SessionRunnerRetry.transient(yield* SessionRunnerRetry.policy(context.session.id), {
            agent: context.agent.id,
            model: context.model.ref,
            hook: prepared.retry,
          })
          for (const request of [
            first,
            LLMRequest.update(first, {
              messages: [
                ...first.messages,
                Message.user(
                  "The previous response did not fill in the required summary template. Do not call tools. Return the summary as text using the exact section headings from the template.",
                ),
              ],
            }),
          ]) {
            yield* Stream.suspend(() => {
              chunks.length = 0
              providerState = undefined
              failure = undefined
              return llm.stream(request, prepared.options)
            }).pipe(
              Stream.runForEach((event) => {
                if (LLMEvent.is.providerError(event))
                  failure = {
                    type: event.classification === "context-overflow" ? "provider.invalid-request" : "provider.error",
                    message: event.message,
                  }
                if (LLMEvent.is.textDelta(event)) {
                  chunks.push(event.text)
                  // Summaries of earlier parts are working material; the person watches the last one.
                  return live
                    ? bus.publish(SessionEvent.Compaction.Delta, { sessionID: context.session.id, text: event.text })
                    : Effect.void
                }
                if (LLMEvent.is.stepFinish(event)) {
                  providerState =
                    event.providerMetadata?.[
                      context.model.model.route.providerMetadataKey ?? context.model.model.provider
                    ]
                  const step = SessionUsage.record(event.usage, context.model.cost)
                  usage = usage ? SessionUsage.add(usage, step) : step
                }
                if (LLMEvent.is.finish(event)) {
                  if (event.reason.normalized === "length")
                    failure = {
                      type: "compaction.failed",
                      message: "Compaction summary reached the output token limit",
                    }
                  if (event.reason.normalized === "content-filter")
                    failure = {
                      type: "provider.content-filter",
                      message: "Compaction summary was blocked by the provider",
                    }
                  if (event.reason.normalized === "unknown")
                    return Effect.fail(
                      new AIError({
                        reason: new InvalidProviderOutputError({
                          message: "The provider response ended with an unknown finish reason.",
                          classification: "incomplete-stream",
                        }),
                      }),
                    )
                  if (event.reason.normalized === "error")
                    return Effect.fail(
                      new AIError({ reason: new UnknownProviderError({ message: "Compaction generation failed" }) }),
                    )
                }
                return Effect.void
              }),
              transient,
              Effect.catchTag("AI.Error", (error) =>
                Effect.sync(() => {
                  failure = toSessionError(error)
                }),
              ),
              Effect.onInterrupt(() => recordUsage.pipe(Effect.andThen(interrupted(input)))),
            )
            if (failure || hasSummarySection(chunks.join(""))) break
          }
          summary = chunks.join("")
          if (failure || !hasSummarySection(summary)) break
        }
        const counted = failure ? overflowTokens(failure.message) : undefined
        if (counted === undefined || sent <= 0 || counted / sent <= ratio) break
        ratio = counted / sent
        failure = undefined
      }
      yield* recordUsage
      if (failure || !hasSummarySection(summary)) {
        const error = failure ?? {
          type: "compaction.failed" as const,
          message: summary.trim()
            ? "Compaction summary did not match the required template"
            : "Compaction produced no summary",
        }
        return yield* failed({
          sessionID: context.session.id,
          reason: input.reason,
          error,
          inputID: input.inputID,
          ...usage,
        })
      }
      yield* bus.publish(SessionEvent.Compaction.Ended, {
        sessionID: context.session.id,
        reason: input.reason,
        model: context.model.ref,
        providerState,
        text: summary,
        recent: history.recent,
        ...usage,
      })
      return { status: "completed" as const }
    })
    const compact = Effect.fn("SessionCompaction.compact")(function* (input: AutoInput): Effect.fn.Return<Outcome> {
      const request = { ...input, reason: "auto" as const }
      if (input.overflow) return yield* recoverLocally(request)
      if (input.context.model.compaction?.type !== "native") return yield* execute(request)
      return yield* executeProvider(request)
    })
    const required = (input: RequiredInput) => requiredBy(input) !== undefined
    const requiredBy = (input: RequiredInput) => {
      const config = state.get()
      if (!config.auto) return undefined
      // Run the completed checkpoint before considering another automatic compaction.
      const last = input.messages.at(-1)
      if (last?.type === "compaction" && last.status === "completed") return undefined
      // Native usage describes the compaction operation, not the replacement's size. Wait for
      // a primary response to anchor the new window, including after restart or new admission.
      if (
        input.messages.findLastIndex(hasInputUsage) < input.messages.findLastIndex(SessionProviderContext.isCheckpoint)
      )
        return undefined
      if (picturesOverBudget(input, Effect.runSync(image.requestBudget))) return "pictures" as const
      const limit = input.resolved.limit
      const context = windowOf(input.resolved, input.context.session)
      if (context <= 0) return undefined
      const output = Math.min(limit.output, OUTPUT_TOKEN_MAX)
      const promptCeiling = Math.min(
        limit.input === undefined ? Number.POSITIVE_INFINITY : limit.input - config.buffer,
        context - Math.max(output, config.buffer),
        // Buff (#1142): a share of the window the model accepts as input, when that is narrower.
        config.percent >= 100
          ? Number.POSITIVE_INFINITY
          : Math.floor((Math.min(context, limit.input ?? context) * config.percent) / 100),
      )
      return estimateTokens(input) >= promptCeiling ? ("window" as const) : undefined
    }
    const compactManual = Effect.fn("SessionCompaction.compactManual")(function* (input: ManualInput) {
      if (findTailStart(input.messages, state.get().tokens) === undefined)
        return yield* failed({
          sessionID: input.session.id,
          reason: "manual",
          error: { type: "compaction.unavailable", message: "Nothing to compact yet" },
          inputID: input.inputID,
        })
      return yield* input.resolveContext(input.session).pipe(
        Effect.matchEffect({
          onFailure: (cause) =>
            failed({
              sessionID: input.session.id,
              reason: "manual",
              error: toSessionError(cause),
              inputID: input.inputID,
            }),
          onSuccess: (context) => {
            const request = {
              context,
              instructionUpdate: context.instructionUpdate,
              prepare: input.prepare,
              reason: "manual" as const,
              inputID: input.inputID,
              started: input.started,
            }
            return context.model.compaction?.type === "native" ? executeProvider(request) : execute(request)
          },
        }),
      )
    })
    return Service.of({
      transform: state.transform,
      reload: state.reload,
      enabled: () => state.get().auto,
      required,
      requiredBy,
      compact,
      compactManual,
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Bus.node, Database.node, llmClient, Image.node],
})

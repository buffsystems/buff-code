export * as SessionModelRequest from "./model-request.js"

import { BuffMemoryPassRoles } from "../buff/memory-pass-roles.js"
import {
  type ContentPart,
  GenerationOptions,
  type GenerationOptionsFields,
  HttpOptions,
  LanguageModel,
  LLM,
  LLMRequest,
  Message,
  SystemPart,
} from "@opencode/ai"
import type { StreamOptions } from "@opencode/ai/route"
import type {
  SessionCompaction,
  SessionContext,
  SessionGenerate,
  SessionRequest,
  SessionRequestKind,
  SessionTitle,
} from "@opencode/plugin/effect/session"
import type { Agent } from "@opencode/schema/agent"
import type { Model } from "@opencode/schema/model"
import type { FileAttachment } from "@opencode/schema/prompt"
import type { Content } from "@opencode/schema/tool"
import { Cause, Context, Effect, Layer, Result, Stream } from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import path from "node:path"
import { App } from "../app.js"
import { Image } from "../image.js"
import { TextAttachment } from "../text-attachment.js"
import { Permission } from "../permission.js"
import { PluginHooks } from "../plugin/hooks.js"
import { QuestionTool } from "../tool/plugin/question.js"
import { Tool } from "../tool.js"
import { SessionModelTransport } from "./model-transport.js"
import { SessionProviderContext } from "./provider-context.js"
import { SessionRunnerModel } from "./runner/model.js"
import { SessionSchema } from "./schema.js"
import { SessionSystemPrompt } from "./system-prompt.js"
import { toLLMMessages, userAttachmentContent } from "./runner/to-llm-message.js"
import type { SessionMessage } from "./message.js"
import { SessionMediaFiles } from "./media-files.js"
import { BuffAttachment } from "@opencode/schema/buff-attachment"
import { BuffProviderFetch } from "../buff/provider-fetch.js"

const imageRemoved = (name: string | undefined) =>
  `[${name ? `The image ${SessionMediaFiles.quotedName(name)}` : "An image"} was removed to fit the request size and is no longer visible. Do not make claims about its contents from memory. If needed, read the file again or ask the user to attach it again.]`
const GENERATION_KEYS = new Set(Object.keys(GenerationOptions.fields))

/** Tool errors, plus the user declining a permission or dismissing a question. */
export type ExecuteError = Tool.Error | Permission.DeclinedError | QuestionTool.CancelledError

export interface Prepared<Event = SessionRequest> {
  readonly event: Event
  readonly request: LLMRequest
  readonly options: StreamOptions
  /**
   * Buff (#1308): the attachments of one message as this request shows them — content the model reads, or
   * text with the path the file is saved at. Claude Code gets its messages apart from `request`.
   */
  readonly attachments: (files: ReadonlyArray<FileAttachment>) => ReadonlyArray<ContentPart>
  readonly retry: (event: PluginHooks.Domains["session"]["retry"]) => Effect.Effect<void>
  /** Runs a tool call against the tools this request advertised. */
  readonly executeTool: (
    input: Parameters<Tool.Snapshot["execute"]>[0],
  ) => Effect.Effect<Tool.NormalizedResult, ExecuteError>
}

export interface Input {
  readonly session: SessionSchema.Info
  /** The assistant message the request answers (Buff, #439): named to the model-request hook. */
  readonly messageID?: SessionMessage.ID
  readonly agent: Agent.ID
  readonly model: SessionRunnerModel.Resolved
  readonly tools?: Tool.Snapshot
  readonly system: Array<SystemPart>
  readonly messages: Array<Message>
  /**
   * Buff (#1137, #1145): instruction files and memory for the head of the first user message. They join
   * the messages after the plugin hooks: a context-pruning plugin never sees them, so it can neither
   * fold them into a summary nor shift the bytes the cached prefix starts with.
   */
  readonly opening?: string
  readonly toolChoice?: LLM.RequestInput["toolChoice"]
  /** Форматы файлов, которые человек решил больше не отправлять модели в этой сессии, и как (#757). */
  readonly omitMedia?: SessionMediaFiles.Omitted
  /** Only the durable runner may use a stateful WebSocket. */
  readonly webSocket?: "session"
}

export const baseTranscript = (input: {
  readonly agent: Agent.Info
  readonly model: SessionRunnerModel.Resolved
  readonly tools: Tool.Snapshot
  readonly initial: string
  /** Buff (#1137): instruction files and memory, for the head of the first user message. */
  readonly opening?: string
  readonly messages: ReadonlyArray<SessionMessage.Info>
}) => {
  const providerMetadataKey = input.model.model.route.providerMetadataKey ?? input.model.model.provider
  return {
    providerMetadataKey,
    system: [
      input.agent.system
        ? input.agent.system
        : SessionSystemPrompt.make(input.tools.definitions.map((tool) => tool.name)),
      input.initial,
    ]
      .filter((part) => part.length > 0)
      .map(SystemPart.make),
    messages: toLLMMessages(input.messages, input.model.ref, providerMetadataKey),
    /** Joins the messages in `prepare`, after the plugin hooks (#1145). */
    opening: input.opening ?? "",
  }
}

/**
 * Buff (#1137): the content of instruction files and of memory goes to the model at the head of
 * the first user message, not in the system prompt. The block is the epoch baseline — the same
 * bytes on every request until compaction starts a new epoch — and the first user message of the
 * replayed history does not change between requests, so the request prefix stays cacheable. The
 * message's own content follows the block untouched.
 *
 * History with no user message at all (it opens with a provider's own checkpoint and the model is
 * still continuing) gets the block as a user message of its own right after the checkpoint: a
 * provider checkpoint must stay first.
 */
export const withOpening = (messages: Message[], opening: string): Message[] => {
  if (!opening) return messages
  const block = Message.text(opening)
  const at = messages.findIndex((message) => message.role === "user")
  if (at !== -1) {
    const first = messages[at]!
    return messages.with(at, Message.make({ ...first, content: [block, ...first.content] }))
  }
  const checkpoints = messages.findIndex((message) => !message.content.some((part) => part.type === "compaction"))
  const after = checkpoints === -1 ? messages.length : checkpoints
  return [...messages.slice(0, after), Message.make({ role: "user", content: [block] }), ...messages.slice(after)]
}

const SAVED_HINT = (path: string) =>
  ` The file is saved at ${path}: analyse it with code or command-line tools if the task needs it.`

const replacement = (
  mime: string,
  name: string | undefined,
  data: string | Uint8Array,
  capabilities: Model.Capabilities,
  options: ReplaceOptions,
) => {
  const omitted: SessionMediaFiles.Omitted = options.omitted ?? new Map()
  if (!SessionMediaFiles.isReplaced(mime, capabilities, omitted)) return undefined
  const saved = options.saved?.get(SessionMediaFiles.mediaKey(data))
  const hint = saved === undefined ? "" : SAVED_HINT(saved)
  const modality = BuffAttachment.modalityOf(mime)
  // #971: a .pptx, a .zip — no model reads them as content; the model gets the path to the file
  // (on a line of its own, like a text attachment: providers join text parts as they are).
  if (!modality) {
    const file = name ? `the file ${SessionMediaFiles.quotedName(name)}` : "a file"
    return {
      type: "text" as const,
      text:
        saved === undefined
          ? `\n\nERROR: The user attached ${file}, but it could not be saved for reading. Inform the user.`
          : `\n\nThe user attached ${file}.${hint}`,
    }
  }
  const label = name ? SessionMediaFiles.quotedName(name) : modality
  const kind = modality === "image" ? "an image" : `a ${modality} file`
  // #757: «без файлов» — модель знает, что файл был, и не читает его; «кодом» — получает путь.
  if (omitted.get(modality) === "ignore")
    return {
      type: "text" as const,
      text: `${label} is not attached as ${kind}: in this session the user chose to go on without ${modality} files. Do not try to read it.`,
    }
  if (omitted.has(modality))
    return {
      type: "text" as const,
      text: `${label} is not attached as ${kind}: in this session the user asked to analyse ${modality} files with code instead.${hint}`,
    }
  return {
    type: "text" as const,
    text: `ERROR: Cannot read ${label} (this model does not support ${modality} input).${hint} Inform the user.`,
  }
}

export interface ReplaceOptions {
  /** Форматы, которые человек решил больше не отправлять модели, и как (#757). */
  readonly omitted?: SessionMediaFiles.Omitted
  /** Пути сохранённых файлов по `SessionMediaFiles.mediaKey`. */
  readonly saved?: ReadonlyMap<string, string>
  /** До какого размера текстовое вложение уходит модели целиком (#1075); по умолчанию — движка. */
  readonly textInlineMaxBytes?: number
}

/** Приложенный текст (#1075): целиком или путём и началом — по размеру, рядом с путём, где он сохранён. */
const textPart = (part: Extract<ContentPart, { type: "media" }>, options: ReplaceOptions) => {
  const description = (part.metadata as { description?: unknown } | undefined)?.description
  return Message.text(
    TextAttachment.forModel({
      text: (typeof part.data === "string" ? Buffer.from(part.data, "base64") : Buffer.from(part.data)).toString(
        "utf8",
      ),
      name: part.filename,
      description: typeof description === "string" ? description : undefined,
      saved: options.saved?.get(SessionMediaFiles.mediaKey(part.data)),
      inlineMaxBytes: options.textInlineMaxBytes ?? TextAttachment.DEFAULT_INLINE_MAX_BYTES,
    }),
  )
}

export const unsupportedParts = (
  messages: LLMRequest["messages"],
  capabilities: Model.Capabilities,
  options: ReplaceOptions = {},
) =>
  messages.map((message) =>
    Message.make({
      ...message,
      content: message.content.map((part) => {
        if (part.type === "media") {
          if (part.mediaType === TextAttachment.MIME) return textPart(part, options)
          return replacement(part.mediaType, part.filename, part.data, capabilities, options) ?? part
        }
        if (part.type !== "tool-result" || part.result.type !== "content") return part
        return {
          ...part,
          result: {
            ...part.result,
            value: part.result.value.map((item: Content) => {
              if (item.type !== "file") return item
              return replacement(item.mime, item.name, item.uri, capabilities, options) ?? item
            }),
          },
        }
      }),
    }),
  )

/**
 * Keeps the pictures of one request within `budget` base64 bytes (#1034): every read picture stays in
 * the history, so their sum grows past what a provider accepts in one body. The newest pictures keep
 * their place; from the first one that no longer fits, every older picture gives way to a note.
 */
const isImage = (mime: string) => mime.toLowerCase().startsWith("image/")

/** The base64 size of every picture of a request, in the order of the messages. */
const imageSizes = (messages: LLMRequest["messages"]) => {
  const size = (data: string | Uint8Array) =>
    typeof data === "string" ? Buffer.byteLength(data) : Math.ceil(data.byteLength / 3) * 4
  return messages.flatMap((message) =>
    message.content.flatMap((part) => {
      if (part.type === "media") return isImage(part.mediaType) ? [size(part.data)] : []
      if (part.type !== "tool-result" || part.result.type !== "content") return []
      return part.result.value.flatMap((item: Content) =>
        item.type === "file" && isImage(item.mime) ? [size(item.uri)] : [],
      )
    }),
  )
}

/**
 * Buff (#1142): what the pictures of a request weigh. Compaction compares it with the budget and
 * runs before `boundImages` would have to take a picture out of the history.
 */
export const imageBytes = (messages: LLMRequest["messages"]) =>
  imageSizes(messages).reduce((sum, bytes) => sum + bytes, 0)

export const boundImages = (
  messages: LLMRequest["messages"],
  budget: number = Image.DEFAULT_MAX_REQUEST_BASE64_BYTES,
) => {
  // Newest first: the walk below visits parts in the same order, so sizes need no keys.
  const sizes = imageSizes(messages).toReversed()
  if (sizes.reduce((sum, bytes) => sum + bytes, 0) <= budget) return messages

  let kept = 0
  const fits = sizes.findIndex((bytes) => (kept += bytes) > budget)
  let remaining = sizes.length
  // True while the picture is among the `fits` newest ones.
  const keep = () => remaining-- <= fits
  return messages.map((message) =>
    Message.make({
      ...message,
      content: message.content.map((part) => {
        if (part.type === "media")
          return !isImage(part.mediaType) || keep() ? part : Message.text(imageRemoved(part.filename))
        if (part.type !== "tool-result" || part.result.type !== "content") return part
        return {
          ...part,
          result: {
            ...part.result,
            value: part.result.value.map((item: Content) =>
              item.type !== "file" || !isImage(item.mime) || keep()
                ? item
                : { type: "text" as const, text: imageRemoved(item.name) },
            ),
          },
        }
      }),
    }),
  )
}

type Definitions = PluginHooks.Domains["session"]["context"]["tools"]

/** Builds the model request for each session flow. Each entry runs its own plugin hook. */
export interface Interface {
  readonly primary: (input: Input) => Effect.Effect<Prepared<SessionContext>>
  readonly compaction: (input: Input) => Effect.Effect<Prepared<SessionCompaction>>
  readonly generate: (input: Input) => Effect.Effect<Prepared<SessionGenerate>>
  readonly title: (input: Input) => Effect.Effect<Prepared<SessionTitle>>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionModelRequest") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.Service
    const transport = yield* SessionModelTransport.Service
    const app = yield* App.Metadata
    const global = yield* Global.Service
    const image = yield* Image.Service
    const textAttachments = yield* TextAttachment.Service
    const prepare = Effect.fn("SessionModelRequest.prepare")(function* <
      S extends SessionRequest & { tools?: Definitions },
    >(kind: SessionRequestKind, input: Input, shape: (draft: SessionRequest, tools: Definitions) => Effect.Effect<S>) {
      const session = input.session
      const model = input.model
      const scope = { sessionID: session.id, messageID: input.messageID, agent: input.agent, model: model.ref, kind }
      const tools = input.tools ?? {
        definitions: [],
        execute: () => new Tool.Error({ message: "Tools are not available for this request" }),
      }
      // Remember which tool each definition object came from. Hooks rename a tool by moving
      // its definition to a new key, so after the hook we find the tool by object identity.
      const given = new Map(
        tools.definitions.map((t) => [{ description: t.description, input: { ...t.inputSchema } }, t] as const),
      )
      const shaped = yield* shape(
        { sessionID: session.id, model: model.ref, system: input.system, messages: input.messages, options: {} },
        Object.fromEntries(Array.from(given, ([d, t]) => [t.name, d])),
      )
      const messages = withOpening(shaped.messages, input.opening ?? "")
      // Match by identity first, then by key. Entries matching neither were invented by a
      // hook and are dropped. `t.name` stays the real name so execution can map renames back.
      const byName = new Map(tools.definitions.map((t) => [t.name, t]))
      const hooked = new Map(
        Object.entries(shaped.tools ?? {}).flatMap(([name, d]) => {
          const t = given.get(d) ?? byName.get(name)
          return t ? [[name, { ...t, description: d.description, inputSchema: d.input }] as const] : []
        }),
      )
      const entries = Object.entries(shaped.options)
      const generation = Object.fromEntries(entries.filter(([k]) => GENERATION_KEYS.has(k))) as GenerationOptionsFields
      const providerOptions = Object.fromEntries(entries.filter(([k]) => !GENERATION_KEYS.has(k)))
      const root = session.fork?.sessionID ?? session.id
      // Файл, который модель получит текстом, лежит на диске: модели называется путь к нему (#757).
      const omitted: SessionMediaFiles.Omitted = input.omitMedia ?? new Map()
      const saved = yield* Effect.tryPromise(() =>
        SessionMediaFiles.save(
          SessionMediaFiles.replaced(messages, model.capabilities, omitted),
          path.join(global.tmp, "attachments", session.id),
        ),
      ).pipe(
        Effect.tapError((error) => Effect.logWarning("attachment files were not saved", error)),
        Effect.orElseSucceed(() => new Map<string, string>()),
      )
      const pictures = yield* image.requestBudget
      const shown: ReplaceOptions = { omitted, saved, textInlineMaxBytes: yield* textAttachments.inlineMaxBytes }
      const base = LLM.request({
        model: model.model,
        http: {
          headers: {
            "x-session-affinity": session.id,
            "X-Session-Id": session.id,
            ...(session.parentID ? { "x-parent-session-id": session.parentID } : {}),
            "User-Agent": App.useragent(app),
            "x-opencode-project": session.projectID,
            "x-opencode-session": session.id,
            "x-opencode-client": app.name,
          },
        },
        // TODO: Persist cache lineage so nested forks reuse the root session's cache key.
        promptCacheKey: /^ses_[0-9a-f]{64}$/.test(root) ? root.slice(4) : root,
        // Buff (#1137): a background memory pass is a small request of its own — its role's text and
        // its task. Nothing a plugin adds for an ordinary chat (the environment, skills, connections,
        // the model's name) goes with it, so the request starts with the same bytes every time.
        system: BuffMemoryPassRoles.isRole(String(input.agent)) ? shaped.system.slice(0, 1) : shaped.system,
        messages: boundImages(unsupportedParts(messages, model.capabilities, shown), pictures),
        tools: Array.from(hooked, ([name, t]) => ({ ...t, name })),
        toolChoice: input.toolChoice,
        generation: Object.keys(generation).length === 0 ? undefined : generation,
        providerOptions: Object.keys(providerOptions).length === 0 ? undefined : providerOptions,
      })

      const baseURL = base.model.route.endpoint.baseURL
      const modelHook = yield* hooks.trigger("session", "model.request", {
        ...scope,
        baseURL: typeof baseURL === "string" ? baseURL : undefined,
        headers: { ...base.http?.headers },
      })
      const route =
        modelHook.baseURL !== undefined && modelHook.baseURL !== baseURL
          ? base.model.route.with({ endpoint: { baseURL: modelHook.baseURL } })
          : base.model.route
      const request = LLMRequest.update(base, {
        model: route === base.model.route ? base.model : LanguageModel.update(base.model, { route }),
        http: new HttpOptions({
          body: base.http?.body,
          headers: Object.keys(modelHook.headers).length === 0 ? undefined : modelHook.headers,
          query: base.http?.query,
        }),
      })
      // History selects native windows against the catalog route before hooks run. A newly installed
      // routing hook must not send an existing opaque window to another deployment; `prepare` has no
      // error channel, so like hook failures this surfaces as a defect.
      const selected = SessionProviderContext.provenance(model)
      if (
        selected &&
        !SessionProviderContext.compatible(
          selected,
          SessionProviderContext.provenance({ model: request.model, ref: model.ref }),
        ) &&
        request.messages.some((message) => message.content.some((part) => part.type === "compaction"))
      )
        return yield* Effect.die(
          new Error("Provider context is incompatible with the route selected by model request hooks"),
        )

      const hasHttpHooks =
        (yield* hooks.has("session", "http.request", model.ref.providerID)) ||
        (yield* hooks.has("session", "http.response", model.ref.providerID))
      // Buff (#966): a provider that answers its own requests is not reached over the network.
      const answering = BuffProviderFetch.get(model.ref.providerID)
      const http: StreamOptions["http"] = hasHttpHooks
        ? (req, handler) =>
            Effect.gen(function* () {
              const before = yield* hooks.trigger("session", "http.request", {
                ...scope,
                request: yield* HttpClientRequest.toWeb(req),
              })
              let sent = HttpClientRequest.fromWeb(before.request)
              if (before.request.body)
                sent = HttpClientRequest.bodyUint8Array(
                  sent,
                  new Uint8Array(yield* Effect.promise(() => before.request.clone().arrayBuffer())),
                  before.request.headers.get("content-type") ?? undefined,
                )
              const res = yield* answering ? BuffProviderFetch.answer(answering, sent) : handler(sent)
              const after = yield* hooks.trigger("session", "http.response", {
                ...scope,
                request: before.request,
                response: new Response(
                  [204, 205, 304].includes(res.status) ? null : yield* Stream.toReadableStreamEffect(res.stream),
                  { status: res.status, headers: res.headers },
                ),
              })
              return HttpClientResponse.fromWeb(sent, after.response)
            }).pipe(Effect.mapError((cause) => (cause instanceof Error ? cause : new Error(String(cause)))))
        : answering
          ? (req) => BuffProviderFetch.answer(answering, req)
          : undefined
      // HTTP hooks wrap every HTTP request, including the WebSocket fallback path. The route decides
      // which transport actually carries the request, so both hook families are always offered.
      const webSocket =
        input.webSocket === "session" && model.transport === "websocket"
          ? transport.bind(session.id, {
              handshake: (connect) =>
                hooks
                  .trigger("session", "experimental.ws.handshake", {
                    ...scope,
                    url: connect.url,
                    headers: connect.headers,
                  })
                  .pipe(Effect.map((event) => ({ url: event.url, headers: event.headers }))),
              send: (frame) =>
                hooks
                  .trigger("session", "experimental.ws.send", { ...scope, frame })
                  .pipe(Effect.map((event) => event.frame)),
              receive: (frame) =>
                hooks
                  .trigger("session", "experimental.ws.receive", { ...scope, frame })
                  .pipe(Effect.map((event) => event.frame)),
            })
          : undefined

      return {
        event: shaped,
        request,
        options: { ...(http ? { http } : {}), ...(webSocket ? { webSocket } : {}) },
        attachments: (files: ReadonlyArray<FileAttachment>) =>
          unsupportedParts(
            [Message.make({ role: "user", content: userAttachmentContent(files) })],
            model.capabilities,
            shown,
          ).flatMap((message) => message.content),
        retry: (event: Parameters<Prepared["retry"]>[0]) =>
          hooks.trigger("session", "retry", event).pipe(Effect.asVoid),
        // Permission.assert and the question tool throw declines as defects so tools cannot
        // catch them and turn a "no" into model-visible output. Recover them here as failures.
        executeTool: (call: Parameters<Prepared["executeTool"]>[0]) =>
          tools.execute({ ...call, definitions: hooked }).pipe(
            Effect.catchCauseFilter(
              (cause) => {
                const decline = cause.reasons.flatMap((r) =>
                  Cause.isDieReason(r) &&
                  (r.defect instanceof Permission.DeclinedError || r.defect instanceof QuestionTool.CancelledError)
                    ? [r.defect]
                    : [],
                )[0]
                return decline ? Result.succeed(decline) : Result.fail(cause)
              },
              (decline) => Effect.fail(decline),
            ),
          ),
      }
    })

    const agentHook =
      (name: "context" | "compaction" | "generate", agent: Agent.ID) => (draft: SessionRequest, tools: Definitions) =>
        hooks.trigger("session", name, { ...draft, agent, tools })

    return Service.of({
      primary: (input) => prepare("primary", input, agentHook("context", input.agent)),
      compaction: (input) => prepare("compaction", input, agentHook("compaction", input.agent)),
      generate: (input) => prepare("generate", input, agentHook("generate", input.agent)),
      title: (input) => prepare("title", input, (draft) => hooks.trigger("session", "title", draft)),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [PluginHooks.node, SessionModelTransport.node, App.node, Global.node, Image.node, TextAttachment.node],
})

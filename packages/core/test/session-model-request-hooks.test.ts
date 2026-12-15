import { describe, expect } from "bun:test"
import { Message } from "@opencode/ai"
import { OpenAIChat } from "@opencode/ai/protocols"
import { Agent } from "@opencode/schema/agent"
import { Money } from "@opencode/schema/money"
import { Session } from "@opencode/schema/session"
import type { SessionRequestKind } from "@opencode/plugin/effect/session"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Image } from "@opencode/core/image"
import { Location } from "@opencode/core/location"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { BuffProviderFetch } from "@opencode/core/buff/provider-fetch"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { DateTime, Effect, Layer, Stream } from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"
import { tempGlobalLayer } from "./fixture/global"
import { textAttachmentDefault } from "./lib/text-attachment"

const it = testEffect(Layer.merge(PluginTestLayer, AppNodeBuilder.build(Image.node)))

const KINDS: ReadonlyArray<SessionRequestKind> = ["primary", "compaction", "title", "generate"]

const session = Session.Info.make({
  id: Session.ID.make("ses_hook_kind"),
  projectID: Project.ID.global,
  cost: Money.USD.zero,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
  location: Location.Ref.make({ directory: AbsolutePath.make("/project") }),
})
const model = SessionRunnerModel.resolved(OpenAIChat.route.model({ id: "gpt-5.5", provider: "test" }), {
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  cost: [],
  limit: { context: 200_000, output: 32_000 },
})
const transport = SessionModelTransport.Service.of({
  bind: () => ({ execute: () => Effect.die("unused WebSocket execution") }),
  close: () => Effect.void,
  closeAll: Effect.void,
})

describe("SessionModelRequest HTTP hooks", () => {
  it.effect("tags every Session request kind on http.request and http.response", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const seen: Array<{ hook: string; kind: SessionRequestKind; agent: Agent.ID }> = []
      yield* hooks.register("session", "http.request", (event) =>
        Effect.sync(() => {
          seen.push({ hook: "request", kind: event.kind, agent: event.agent })
        }),
      )
      yield* hooks.register("session", "http.response", (event) =>
        Effect.sync(() => {
          seen.push({ hook: "response", kind: event.kind, agent: event.agent })
        }),
      )
      const requests = yield* SessionModelRequest.Service.pipe(Effect.provide(SessionModelRequest.layer.pipe(Layer.provide(Layer.merge(tempGlobalLayer, textAttachmentDefault)))))

      for (const kind of KINDS) {
        const prepared = yield* requests[kind]({
          session,
          agent: Agent.ID.make("build"),
          model,
          system: [],
          messages: [],
        })
        const http = prepared.options.http
        if (!http) throw new Error(`Expected HTTP middleware for ${kind}`)
        yield* http(HttpClientRequest.post("https://example.test/v1/chat/completions"), (request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))),
        )
      }

      expect(seen).toEqual(
        KINDS.flatMap((kind) => [
          { hook: "request", kind, agent: Agent.ID.make("build") },
          { hook: "response", kind, agent: Agent.ID.make("build") },
        ]),
      )
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )

  // Buff (#966): a provider reached over another transport answers its requests itself.
  it.effect("a provider that answers its own requests is not reached over the network; hooks still see both ends", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const seen: string[] = []
      const requests = yield* SessionModelRequest.Service.pipe(Effect.provide(SessionModelRequest.layer.pipe(Layer.provide(Layer.merge(tempGlobalLayer, textAttachmentDefault)))))
      const send = Effect.fnUntraced(function* () {
        const prepared = yield* requests.primary({ session, agent: Agent.ID.make("build"), model, system: [], messages: [] })
        const http = prepared.options.http
        if (!http) throw new Error("Expected HTTP middleware")
        const response = yield* http(
          HttpClientRequest.post("https://example.test/v1/chat/completions").pipe(HttpClientRequest.bodyText('{"model":"fast"}')),
          () => Effect.die("the network must not be reached"),
        )
        return { status: response.status, text: yield* response.text }
      })
      const remove = BuffProviderFetch.register(model.ref.providerID, async (request) => new Response(`answered: ${await request.text()}`, { status: 202 }))
      try {
        // Without hooks the middleware exists for the answering provider alone.
        expect(yield* send()).toEqual({ status: 202, text: 'answered: {"model":"fast"}' })
        yield* hooks.register("session", "http.request", (event) =>
          Effect.sync(() => {
            seen.push("request")
            event.request.headers.set("x-tag", "1")
          }),
        )
        yield* hooks.register("session", "http.response", (event) => Effect.sync(() => void seen.push(`response ${event.response.status}`)))
        expect(yield* send()).toEqual({ status: 202, text: 'answered: {"model":"fast"}' })
        expect(seen).toEqual(["request", "response 202"])
      } finally {
        remove()
      }
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )

  it.effect("offers the WebSocket executor alongside HTTP hooks and routes the WebSocket hooks", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const seen: string[] = []
      yield* hooks.register("session", "http.request", () => Effect.sync(() => void seen.push("http.request")))
      yield* hooks.register("session", "experimental.ws.handshake", (event) =>
        Effect.sync(() => {
          seen.push(`handshake:${event.kind}:${event.url}`)
          event.headers.authorization = "Bearer minted"
          delete event.headers["api-key"]
        }),
      )
      yield* hooks.register("session", "experimental.ws.send", (event) =>
        Effect.sync(() => {
          seen.push(`send:${event.kind}:${event.frame}`)
          event.frame = `${event.frame}+plugin`
        }),
      )
      yield* hooks.register("session", "experimental.ws.receive", (event) =>
        Effect.sync(() => {
          seen.push(`receive:${event.kind}:${event.frame}`)
          event.frame = event.frame.toUpperCase()
        }),
      )
      const bound: Array<{ url: string; headers: Record<string, string> }> = []
      const frames: string[] = []
      const websocketTransport = SessionModelTransport.Service.of({
        bind: (_sessionID, interceptor) => ({
          execute: () =>
            Effect.gen(function* () {
              if (!interceptor?.handshake || !interceptor.send || !interceptor.receive)
                throw new Error("Expected a full WebSocket interceptor")
              bound.push(
                yield* interceptor.handshake({ url: "wss://example.test/v1/responses", headers: { "api-key": "k" } }),
              )
              frames.push(yield* interceptor.send("create"))
              frames.push(yield* interceptor.receive("created"))
              return { frames: Stream.empty, complete: Effect.void }
            }),
        }),
        close: () => Effect.void,
        closeAll: Effect.void,
      })
      const requests = yield* SessionModelRequest.Service.pipe(
        Effect.provide(SessionModelRequest.layer.pipe(Layer.provide(Layer.merge(tempGlobalLayer, textAttachmentDefault)))),
        Effect.provideService(SessionModelTransport.Service, websocketTransport),
      )
      const prepared = yield* requests.primary({
        session,
        agent: Agent.ID.make("build"),
        model: SessionRunnerModel.resolved(OpenAIChat.route.model({ id: "gpt-5.5", provider: "test" }), {
          capabilities: { tools: true, input: ["text"], output: ["text"] },
          cost: [],
          limit: { context: 200_000, output: 32_000 },
          transport: "websocket",
        }),
        system: [],
        messages: [],
        webSocket: "session",
      })

      expect(prepared.options.http).toBeDefined()
      expect(prepared.options.webSocket).toBeDefined()
      yield* prepared.options.webSocket!.execute({} as never)
      expect(bound).toEqual([{ url: "wss://example.test/v1/responses", headers: { authorization: "Bearer minted" } }])
      expect(frames).toEqual(["create+plugin", "CREATED"])
      expect(seen).toEqual([
        "handshake:primary:wss://example.test/v1/responses",
        "send:primary:create",
        "receive:primary:created",
      ])
    }),
  )

  // Buff (#1145): a context-pruning plugin works on the history alone. The instruction files and memory
  // join the first user message after the hooks, so the plugin can neither fold them into a summary nor
  // change the bytes the cached prefix starts with.
  it.effect("the opening block joins the first user message after the context hook", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const seen: string[][] = []
      yield* hooks.register("session", "context", (event) =>
        Effect.sync(() => {
          seen.push(event.messages.flatMap((message) => message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))))
          event.messages.splice(0, 1)
        }),
      )
      const requests = yield* SessionModelRequest.Service.pipe(Effect.provide(SessionModelRequest.layer.pipe(Layer.provide(Layer.merge(tempGlobalLayer, textAttachmentDefault)))))
      const prepared = yield* requests.primary({
        session,
        agent: Agent.ID.make("build"),
        model,
        system: [],
        messages: [Message.user("First task"), Message.assistant("Done"), Message.user("Second task")],
        opening: "MEMORY BLOCK",
      })

      expect(seen).toEqual([["First task", "Done", "Second task"]])
      const texts = prepared.request.messages.map((message) =>
        message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
      )
      // The plugin dropped the first task; the block moved to the next user message, still the head.
      expect(texts).toEqual([["Done"], ["MEMORY BLOCK", "Second task"]])
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )
})

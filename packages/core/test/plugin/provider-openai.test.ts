import { Money } from "@opencode/schema/money"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { OpenAIResponses } from "@opencode/ai/protocols/openai-responses"
import { describe, expect } from "bun:test"
import { ConfigProvider, DateTime, Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { Location } from "@opencode/core/location"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { GithubCopilotPlugin } from "@opencode/core/plugin/provider/github-copilot"
import { OpenAIPlugin } from "@opencode/core/plugin/provider/openai"
import { Project } from "@opencode/core/project"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { testEffect } from "../lib/effect"
import { drain } from "../lib/clock"
import { PluginTestLayer } from "./fixture"
import { tempGlobalLayer } from "../fixture/global"
import { imagePassthrough } from "../lib/image"
import { textAttachmentDefault } from "../lib/text-attachment"

const it = testEffect(PluginTestLayer)

// The subscription server's own model list; `undefined` = the server does not answer.
const remote = { body: undefined as unknown, requests: [] as HttpClientRequest.HttpClientRequest[] }
const http = HttpClient.make((request) =>
  Effect.sync(() => {
    remote.requests.push(request)
    return HttpClientResponse.fromWeb(
      request,
      remote.body === undefined ? new Response("down", { status: 503 }) : Response.json(remote.body),
    )
  }),
)

const addPlugin = Effect.fn(function* () {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin, OpenAIPlugin.id)
  yield* OpenAIPlugin.effect(host).pipe(Effect.provideService(HttpClient.HttpClient, http))
})

const chatgpt = Effect.fn(function* () {
  const credentials = yield* Credential.Service
  yield* credentials.create({
    integrationID: Integration.ID.make("openai"),
    value: Credential.OAuth.make({
      type: "oauth",
      methodID: Integration.MethodID.make("chatgpt-browser"),
      access: "chatgpt-token",
      refresh: "refresh",
      expires: Date.now() + 60_000,
      metadata: { accountID: "acct_123" },
    }),
  })
})

const LISTED = {
  models: [
    {
      slug: "gpt-6.2-sol",
      display_name: "GPT-6.2-Sol",
      visibility: "list",
      context_window: 500_000,
      default_reasoning_level: "low",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
      input_modalities: ["text", "image"],
    },
    {
      slug: "gpt-5.6-sol",
      display_name: "GPT-5.6-Sol",
      visibility: "list",
      context_window: 272_000,
      supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
      additional_speed_tiers: [],
    },
    {
      slug: "gpt-6.2-luna",
      display_name: "GPT-6.2-Luna",
      visibility: "list",
      supported_reasoning_levels: [{ effort: "low" }],
      additional_speed_tiers: ["fast"],
    },
    { slug: "codex-auto-review", display_name: "Codex Auto Review", visibility: "hide", context_window: 272_000 },
  ],
}

const addGithubCopilotPlugin = Effect.fn(function* () {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin)
  yield* GithubCopilotPlugin.effect(host)
})

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected value")
  return value
}

const request = Effect.fn(function* (providerID: Provider.ID, baseURL: string) {
  const hooks = yield* PluginHooks.Service
  const event = yield* hooks.trigger("session", "model.request", {
    sessionID: Session.ID.make("ses_test"),
    agent: Agent.ID.make("build"),
    model: Model.Ref.make({ providerID, id: Model.ID.make("gpt-5.5") }),
    kind: "primary",
    baseURL,
    headers: {},
  })
  return {
    baseURL: event.baseURL,
    headers: event.headers,
    hasHttpHooks:
      (yield* hooks.has("session", "http.request", providerID)) ||
      (yield* hooks.has("session", "http.response", providerID)),
  }
})

describe("OpenAIPlugin", () => {
  it.effect("registers browser and headless ChatGPT OAuth methods", () =>
    Effect.gen(function* () {
      yield* addPlugin()
      const integrations = yield* Integration.Service
      expect((yield* integrations.get(Integration.ID.make("openai")))?.methods).toEqual([
        {
          id: Integration.MethodID.make("chatgpt-browser"),
          type: "oauth",
          label: "ChatGPT Pro/Plus (browser)",
        },
        {
          id: Integration.MethodID.make("chatgpt-headless"),
          type: "oauth",
          label: "ChatGPT Pro/Plus (headless)",
        },
      ])
    }),
  )

  it.effect("routes a ChatGPT connection to the subscription server, and offers nothing it has not listed", () =>
    Effect.gen(function* () {
      // The subscription server does not answer and has never answered: there is no list to offer.
      remote.body = undefined
      const catalog = yield* Provider.Service
      const models = yield* Model.Service
      yield* catalog.transform((catalog) => {
        catalog.update(Provider.ID.openai, (draft) => {
          draft.package = "@opencode/ai/providers/openai"
        })
        // A model kept from an API-key list is no model of the subscription.
        catalog.models.update(Provider.ID.openai, Model.ID.make("gpt-5.5"), () => {})
      })
      yield* chatgpt()
      yield* addPlugin()
      yield* drain

      const direct = yield* request(Provider.ID.openai, "https://api.openai.com/v1")
      const custom = yield* request(Provider.ID.make("custom-openai"), "https://custom.example/v1")
      const proxy = yield* request(Provider.ID.openai, "https://proxy.example/v1?region=us")

      const provider = required(yield* catalog.get(Provider.ID.openai))
      expect(provider.package).toBe("@opencode/ai/providers/openai")
      expect(provider.settings).toMatchObject({ baseURL: "https://chatgpt.com/backend-api/codex" })
      expect(provider.headers).toMatchObject({
        originator: "opencode",
        "chatgpt-account-id": "acct_123",
        "x-codex-beta-features": "remote_compaction_v2",
      })
      expect(direct.baseURL).toBe("https://chatgpt.com/backend-api/codex")
      expect(direct.headers).toMatchObject({ originator: "opencode", "session-id": "ses_test" })
      expect(direct.hasHttpHooks).toBe(false)
      expect(custom.headers).not.toHaveProperty("originator")
      expect(proxy.baseURL).toBe("https://proxy.example/v1?region=us")
      expect(proxy.headers).toMatchObject({ originator: "opencode", "session-id": "ses_test" })
      expect(required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-5.5"))).enabled).toBe(false)
    }),
  )

  it.effect("opens on the last list the subscription server sent while it does not answer (#1143)", () =>
    Effect.gen(function* () {
      remote.body = LISTED
      const catalog = yield* Provider.Service
      yield* catalog.transform((catalog) => {
        catalog.update(Provider.ID.openai, (draft) => {
          draft.package = "@opencode/ai/providers/openai"
        })
      })
      yield* chatgpt()
      yield* addPlugin()
      yield* drain
      // The next start: the server is down, the window opens on what it sent last.
      remote.body = undefined
      yield* addPlugin()
      yield* drain
      const models = yield* Model.Service
      expect(required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-6.2-sol")))).toMatchObject({
        name: "GPT-6.2-Sol",
        enabled: true,
      })
    }),
  )

  it.effect("no faster or cheaper copy unless the subscription server names that tier (#1143)", () =>
    Effect.gen(function* () {
      remote.body = LISTED
      const catalog = yield* Provider.Service
      const models = yield* Model.Service
      // Copies some other source holds for a listed model: flex and priority processing.
      yield* catalog.transform((catalog) => {
        catalog.update(Provider.ID.openai, (draft) => {
          draft.package = "@opencode/ai/providers/openai"
        })
        catalog.models.update(Provider.ID.openai, Model.ID.make("gpt-6.2-sol-flex"), (model) => {
          model.modelID = Model.ID.make("gpt-6.2-sol")
          model.name = "GPT-6.2-Sol Flex"
          model.body = { service_tier: "flex" }
        })
        catalog.models.update(Provider.ID.openai, Model.ID.make("gpt-6.2-luna-flex"), (model) => {
          model.modelID = Model.ID.make("gpt-6.2-luna")
          model.body = { service_tier: "flex" }
        })
      })
      yield* chatgpt()
      yield* addPlugin()
      yield* drain
      const enabled = (id: string) =>
        models.get(Provider.ID.openai, Model.ID.make(id)).pipe(Effect.map((model) => model?.enabled ?? false))
      // The server names no flex tier for any model, and «fast» only for Luna.
      expect(yield* enabled("gpt-6.2-sol-flex")).toBe(false)
      expect(yield* enabled("gpt-6.2-luna-flex")).toBe(false)
      expect(yield* enabled("gpt-6.2-sol-fast")).toBe(false)
      expect(yield* enabled("gpt-6.2-luna-fast")).toBe(true)
      expect(yield* enabled("gpt-6.2-sol")).toBe(true)
    }),
  )

  it.effect("takes the ChatGPT model list from the subscription server (#1142)", () =>
    Effect.gen(function* () {
      remote.body = LISTED
      remote.requests = []
      const catalog = yield* Provider.Service
      const models = yield* Model.Service
      yield* catalog.transform((catalog) => {
        catalog.update(Provider.ID.openai, (draft) => {
          draft.package = "@opencode/ai/providers/openai"
        })
        catalog.models.update(Provider.ID.openai, Model.ID.make("gpt-5.6-sol"), (model) => {
          model.name = "Snapshot Sol"
          model.limit = { context: 1_050_000, input: 922_000, output: 128_000 }
          model.variants = ["none", "low", "medium", "high"].map((id) => ({ id: Model.VariantID.make(id) }))
        })
        catalog.models.update(Provider.ID.openai, Model.ID.make("gpt-5.6-sol-fast"), (model) => {
          model.modelID = Model.ID.make("gpt-5.6-sol")
          model.body = { service_tier: "priority" }
        })
        catalog.models.update(Provider.ID.openai, Model.ID.make("gpt-6-astra"), (model) => {
          model.limit = { context: 1_050_000, input: 922_000, output: 128_000 }
        })
      })
      yield* chatgpt()
      yield* addPlugin()
      yield* drain

      expect(remote.requests[0]?.method).toBe("GET")
      expect(remote.requests[0]?.url).toBe("https://chatgpt.com/backend-api/codex/models")
      expect(remote.requests[0]?.headers).toMatchObject({
        authorization: "Bearer chatgpt-token",
        "chatgpt-account-id": "acct_123",
        originator: "opencode",
      })
      // A model the bundled catalogue has never heard of arrives whole from the server.
      const fresh = required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-6.2-sol")))
      expect(fresh).toMatchObject({
        name: "GPT-6.2-Sol",
        enabled: true,
        cost: [],
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        limit: { context: 628_000, input: 500_000, output: 128_000 },
      })
      expect(fresh.variants.map((variant) => String(variant.id))).toEqual(["low", "medium", "high"])
      // A model both know keeps its catalogue entry and takes the server's window.
      const known = required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-5.6-sol")))
      expect(known).toMatchObject({ enabled: true, limit: { context: 400_000, input: 272_000, output: 128_000 } })
      // …and only the thinking levels the server names for it.
      expect(known.variants.map((variant) => String(variant.id))).toEqual(["low", "high"])
      // Its faster copy is offered only where the server names that speed for the account.
      expect(required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-5.6-sol-fast"))).enabled).toBe(false)
      // What the server does not list for this account is not offered, whatever the catalogue says.
      expect(required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-6-astra"))).enabled).toBe(false)
      // A model the server hides is not offered either.
      expect((yield* models.get(Provider.ID.openai, Model.ID.make("codex-auto-review")))?.enabled ?? false).toBe(false)
      // The faster tier the server names for a model is offered as its own copy on priority processing.
      const fast = required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-6.2-luna-fast")))
      expect(fast).toMatchObject({ modelID: "gpt-6.2-luna", name: "GPT-6.2-Luna Fast", enabled: true })
      expect(fast.body).toEqual({ service_tier: "priority" })
      // A model it names no window for gets the assumed one, and says so.
      expect(required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-6.2-luna"))).limit).toEqual({
        context: 500_000,
        output: 128_000,
        assumed: true,
      })
    }),
  )

  it.effect("keeps the full OpenAI catalog under an API key connection", () =>
    Effect.gen(function* () {
      const catalog = yield* Provider.Service
      const models = yield* Model.Service
      const credentials = yield* Credential.Service
      yield* catalog.transform((catalog) => {
        catalog.update(Provider.ID.openai, (draft) => {
          draft.package = "@opencode/ai/providers/openai"
        })
        catalog.models.update(Provider.ID.openai, Model.ID.make("gpt-5.5"), (model) => {
          model.limit = { context: 1_050_000, input: 922_000, output: 128_000 }
        })
        catalog.models.update(Provider.ID.openai, Model.ID.make("gpt-4.1"), () => {})
      })
      yield* credentials.create({
        integrationID: Integration.ID.make("openai"),
        value: Credential.Key.make({ type: "key", key: "sk-test" }),
      })
      yield* addPlugin()

      const direct = yield* request(Provider.ID.openai, "https://api.openai.com/v1")

      const provider = required(yield* catalog.get(Provider.ID.openai))
      const model = required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-5.5")))
      expect(model.package).toBe("@opencode/ai/providers/openai")
      expect(model.enabled).toBe(true)
      expect(model.limit).toEqual({ context: 1_050_000, input: 922_000, output: 128_000 })
      expect(provider.settings?.transport).toBe("websocket")
      expect(model.settings?.transport).toBeUndefined()
      expect(direct.headers).not.toHaveProperty("originator")
      expect(direct.baseURL).toBe("https://api.openai.com/v1")
      expect(provider.headers).not.toHaveProperty("x-codex-beta-features")
      expect(direct.hasHttpHooks).toBe(false)
      expect(provider.headers).not.toHaveProperty("originator")
      expect(required(yield* models.get(Provider.ID.openai, Model.ID.make("gpt-4.1"))).enabled).toBe(true)
    }),
  )

  it.effect("selects WebSocket only from explicit policy", () =>
    Effect.gen(function* () {
      const credentials = yield* Credential.Service
      yield* credentials.create({
        integrationID: Integration.ID.make("openai"),
        value: Credential.Key.make({ type: "key", key: "sk-test" }),
      })
      yield* addPlugin()
      yield* addGithubCopilotPlugin()
      const executor = { execute: () => Effect.die("unused WebSocket execution") }
      const transport = SessionModelTransport.Service.of({
        bind: () => executor,
        close: () => Effect.void,
        closeAll: Effect.void,
      })
      const sessionID = Session.ID.make("ses_websocket_hooks")
      const agentID = Agent.ID.make("build")
      const route = OpenAIResponses.route.with({
        id: "deployment-responses",
        provider: Provider.ID.azure,
      })
      const prepare = (preference?: Provider.Transport) =>
        Effect.gen(function* () {
          const model = SessionRunnerModel.resolved(route.model({ id: "gpt-5.5" }), {
            capabilities: { tools: true, input: ["text"], output: ["text"] },
            cost: [],
            limit: { context: 200_000, output: 32_000 },
            transport: preference,
          })
          const requests = yield* SessionModelRequest.Service
          return yield* requests.primary({
            session: Session.Info.make({
              id: sessionID,
              projectID: Project.ID.global,
              cost: Money.USD.zero,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
              location: Location.Ref.make({ directory: AbsolutePath.make("/project") }),
            }),
            agent: agentID,
            model,
            tools: { definitions: [], execute: () => Effect.die("unused tool execution") },
            system: [],
            messages: [],
            webSocket: "session",
          })
        }).pipe(
          Effect.provide(
            SessionModelRequest.layer.pipe(
              Layer.provide(Layer.mergeAll(tempGlobalLayer, imagePassthrough, textAttachmentDefault)),
            ),
          ),
          Effect.provideService(SessionModelTransport.Service, transport),
        )

      const prepared = yield* prepare("websocket")
      const defaulted = yield* prepare()
      const disabled = yield* prepare("http")

      expect(prepared.options.webSocket).toBe(executor)
      expect(prepared.options.http).toBeUndefined()
      expect(defaulted.options.webSocket).toBeUndefined()
      expect(disabled.options.webSocket).toBeUndefined()
    }),
  )
})

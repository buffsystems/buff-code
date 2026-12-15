import { describe, expect } from "bun:test"
import { Clock, Effect } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { KV } from "@opencode/core/kv"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ModelListsPlugin } from "@opencode/core/plugin/model-lists"
import { QwenPlugin } from "@opencode/core/plugin/provider/qwen"
import { Provider } from "@opencode/core/provider"
import { Rpc } from "@opencode/core/rpc"
import { BuffModelLists } from "@opencode/schema/buff-model-lists"
import { BuffLocale } from "../../src/buff/locale"
import { drain } from "../lib/clock"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const remote = {
  status: 200,
  body: {} as unknown,
  requests: [] as HttpClientRequest.HttpClientRequest[],
}
const http = HttpClient.make((request) =>
  Effect.sync(() => {
    remote.requests.push(request)
    return HttpClientResponse.fromWeb(request, Response.json(remote.body, { status: remote.status }))
  }),
)
const reset = (body: unknown, status = 200) => {
  remote.body = body
  remote.status = status
  remote.requests = []
}

const addPlugin = Effect.fn(function* () {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin, ModelListsPlugin.id)
  yield* ModelListsPlugin.effect(host).pipe(Effect.provideService(HttpClient.HttpClient, http))
})

const connect = Effect.fn(function* (integrationID: string, value: Credential.Value) {
  const credentials = yield* Credential.Service
  yield* credentials.create({ integrationID: Integration.ID.make(integrationID), value })
})

const DEEPSEEK = {
  object: "list",
  data: [
    { id: "deepseek-v4", name: "DeepSeek V4", context_window: 1_000_000, max_output_tokens: 384_000 },
    { id: "deepseek-v4-lite", owned_by: "deepseek" },
  ],
}

// The plugin's storage namespace, as the plugin host derives it from the plugin id.
const storedKey = (providerID: string) =>
  `plugin:${ModelListsPlugin.id
    .split("")
    .map((value) => value.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("")}:list:${providerID}`

describe("ModelListsPlugin (#1143)", () => {
  it.effect("every provider is defined, with no models until it has answered", () =>
    Effect.gen(function* () {
      reset(DEEPSEEK)
      yield* addPlugin()
      yield* drain
      const providers = yield* Provider.Service
      const models = yield* Model.Service
      const snapshot = yield* providers.snapshot()
      expect(snapshot.records.get(Provider.ID.make("deepseek"))?.provider).toMatchObject({
        name: "DeepSeek",
        package: "@opencode/ai/providers/deepseek",
        settings: { baseURL: "https://api.deepseek.com" },
      })
      expect(snapshot.records.size).toBeGreaterThan(300)
      expect(yield* models.all()).toEqual([])
      expect(remote.requests).toEqual([])
      const integration = yield* Integration.Service
      expect((yield* integration.get(Integration.ID.make("deepseek")))?.methods).toEqual([
        { type: "key" },
        { type: "env", names: ["DEEPSEEK_API_KEY"] },
      ])
    }),
  )

  it.effect("a connected provider is asked in the background, and its answer becomes its models", () =>
    Effect.gen(function* () {
      reset(DEEPSEEK)
      yield* connect("deepseek", Credential.Key.make({ type: "key", key: "sk-test" }))
      yield* addPlugin()
      yield* drain
      expect(remote.requests).toHaveLength(1)
      expect(remote.requests[0]).toMatchObject({ method: "GET", url: "https://api.deepseek.com/models" })
      expect(remote.requests[0]?.headers.authorization).toBe("Bearer sk-test")
      const models = yield* Model.Service
      expect(yield* models.get(Provider.ID.make("deepseek"), Model.ID.make("deepseek-v4"))).toMatchObject({
        name: "DeepSeek V4",
        limit: { context: 1_000_000, output: 384_000 },
        cost: [],
      })
      const lite = yield* models.get(Provider.ID.make("deepseek"), Model.ID.make("deepseek-v4-lite"))
      expect(lite?.limit).toEqual({ context: 500_000, output: 32_000, assumed: true })
      expect(lite?.variants.length).toBeGreaterThan(0)
      // Kept in the database: the next start opens on it.
      const kv = yield* KV.Service
      expect(yield* kv.get(storedKey("deepseek"))).toEqual([
        { id: "deepseek-v4", name: "DeepSeek V4", context: 1_000_000, output: 384_000 },
        { id: "deepseek-v4-lite" },
      ])
    }),
  )

  it.effect("the last list received stays when the provider does not answer", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      yield* kv.set(storedKey("deepseek"), [{ id: "deepseek-v3", name: "DeepSeek V3", context: 128_000 }])
      yield* connect("deepseek", Credential.Key.make({ type: "key", key: "sk-test" }))
      reset({ error: { message: "unavailable" } }, 503)
      yield* addPlugin()
      yield* drain
      expect(remote.requests).toHaveLength(1)
      const models = yield* Model.Service
      expect(yield* models.get(Provider.ID.make("deepseek"), Model.ID.make("deepseek-v3"))).toMatchObject({
        name: "DeepSeek V3",
        limit: { context: 128_000 },
      })
      expect(yield* kv.get(storedKey("deepseek"))).toEqual([
        { id: "deepseek-v3", name: "DeepSeek V3", context: 128_000 },
      ])
    }),
  )

  it.effect("an answer with no list in it does not wipe the last one", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      yield* kv.set(storedKey("deepseek"), [{ id: "deepseek-v3" }])
      yield* connect("deepseek", Credential.Key.make({ type: "key", key: "sk-test" }))
      reset("<html>maintenance</html>")
      yield* addPlugin()
      yield* drain
      const models = yield* Model.Service
      expect(yield* models.get(Provider.ID.make("deepseek"), Model.ID.make("deepseek-v3"))).toBeDefined()
    }),
  )

  it.effect("connecting a key asks for the list at once", () =>
    Effect.gen(function* () {
      reset(DEEPSEEK)
      yield* addPlugin()
      yield* drain
      expect(remote.requests).toEqual([])
      yield* connect("deepseek", Credential.Key.make({ type: "key", key: "sk-new" }))
      yield* drain
      expect(remote.requests.map((request) => request.url)).toEqual(["https://api.deepseek.com/models"])
      const models = yield* Model.Service
      expect(yield* models.get(Provider.ID.make("deepseek"), Model.ID.make("deepseek-v4"))).toBeDefined()
    }),
  )

  it.effect("the key goes only to the address set in the settings, and a new address is asked at once", () =>
    Effect.gen(function* () {
      reset(DEEPSEEK)
      yield* connect("deepseek", Credential.Key.make({ type: "key", key: "sk-test" }))
      const providers = yield* Provider.Service
      const address = (baseURL: string) =>
        providers.transform((editor) =>
          editor.update(Provider.ID.make("deepseek"), (provider) => {
            provider.settings = { ...provider.settings, baseURL }
          }),
        )
      yield* addPlugin()
      // The settings arrive with the plugins after this one, before the first round.
      yield* address("http://proxy.example/v1")
      yield* drain
      expect(remote.requests.map((request) => request.url)).toEqual(["http://proxy.example/v1/models"])
      yield* address("http://other.example/v1")
      yield* drain
      expect(remote.requests.map((request) => request.url)).toEqual([
        "http://proxy.example/v1/models",
        "http://other.example/v1/models",
      ])
    }),
  )

  it.effect("a subscription sign-in is left to its own plugin", () =>
    Effect.gen(function* () {
      reset(DEEPSEEK)
      yield* connect(
        "openai",
        Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("chatgpt-browser"),
          access: "a",
          refresh: "r",
          expires: Date.now() + 3_600_000,
        }),
      )
      yield* addPlugin()
      yield* drain
      expect(remote.requests).toEqual([])
    }),
  )

  it.effect("«Refresh models» asks the provider now and gives the models it has, or the reason in words", () =>
    Effect.gen(function* () {
      reset(DEEPSEEK)
      yield* connect("deepseek", Credential.Key.make({ type: "key", key: "sk-test" }))
      yield* addPlugin()
      yield* drain
      const rpc = (yield* Rpc.Service).client(BuffModelLists.Rpc)
      remote.requests = []
      expect(yield* rpc.refresh({ providerID: "deepseek" })).toEqual({ models: 2 })
      // Asked again although nothing changed: a refresh always asks.
      expect(remote.requests).toHaveLength(1)
      reset({ error: { message: "bad key" } }, 401)
      expect(yield* rpc.refresh({ providerID: "deepseek" })).toEqual({
        error: BuffLocale.t("The provider refused the key ({status}).", { status: 401 }),
      })
      reset({ data: [] })
      expect(yield* rpc.refresh({ providerID: "deepseek" })).toEqual({
        error: BuffLocale.t("The provider's answer has no models in it."),
      })
      // The last list stays through both.
      const models = yield* Model.Service
      expect(yield* models.get(Provider.ID.make("deepseek"), Model.ID.make("deepseek-v4"))).toBeDefined()
      expect(yield* rpc.refresh({ providerID: "groq" })).toEqual({
        error: BuffLocale.t("The provider is not connected."),
      })
    }),
  )

  it.effect("a provider with no list to ask is named, and its refresh says the models are entered by hand", () =>
    Effect.gen(function* () {
      yield* connect("amazon-bedrock", Credential.Key.make({ type: "key", key: "k" }))
      yield* addPlugin()
      yield* drain
      const rpc = (yield* Rpc.Service).client(BuffModelLists.Rpc)
      const manual = yield* rpc.manual({})
      expect(manual).toContain("amazon-bedrock")
      expect(manual).toContain("google-vertex")
      expect(manual).not.toContain("deepseek")
      expect(yield* rpc.refresh({ providerID: "amazon-bedrock" })).toEqual({
        error: BuffLocale.t("This provider gives no list: its models are entered by hand."),
      })
    }),
  )

  it.effect("a signed-in Qwen that gives no list takes its models by hand; one that does, not", () =>
    Effect.gen(function* () {
      const plugin = yield* Plugin.Service
      const answer = { status: 404 }
      yield* QwenPlugin.effect(yield* PluginHost.make(plugin, QwenPlugin.id)).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({ data: [{ id: "qwen4-max" }] }, { status: answer.status }),
              ),
            ),
          ),
        ),
      )
      reset(DEEPSEEK)
      yield* addPlugin()
      yield* connect(
        "qwen",
        Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("device"),
          access: "a",
          refresh: "r",
          expires: (yield* Clock.currentTimeMillis) + 3_600_000,
        }),
      )
      yield* drain
      const rpc = (yield* Rpc.Service).client(BuffModelLists.Rpc)
      expect(yield* rpc.refresh({ providerID: "qwen" })).toEqual({
        error: BuffLocale.t("The provider answered with an error ({status}).", { status: 404 }),
      })
      expect(yield* rpc.manual({})).toContain("qwen")

      answer.status = 200
      expect(yield* rpc.refresh({ providerID: "qwen" })).toEqual({ models: 1 })
      expect(yield* rpc.manual({})).not.toContain("qwen")
    }),
  )
})

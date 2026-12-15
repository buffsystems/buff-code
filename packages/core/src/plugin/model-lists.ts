import { define } from "@opencode/plugin/effect/plugin"
import { Integration } from "@opencode/schema/integration"
import { Effect, Option, Schema, Stream } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import { BuffModelLists } from "@opencode/schema/buff-model-lists"
import { App } from "../app.js"
import { BuffLocale } from "../buff/locale.js"
import { Bus } from "../bus.js"
import { Credential } from "../credential.js"
import { Model } from "../model.js"
import { ModelList } from "../model-list.js"
import { ModelListRefresh } from "../model-list-refresh.js"
import { Provider } from "../provider.js"
import { ProviderDefinitions } from "../provider-definitions.js"

/**
 * Providers and their models (autonomous-dev/cloud-front#1143): every provider from its
 * definition, its models from its own answer. The last answer is kept in the database, so the
 * window opens on it at once and keeps it while the provider is unreachable; the list is asked
 * for in the background — at start, when a key is connected, and hourly. A provider that never
 * answered has no models yet.
 */

// These providers' own plugins ask for their lists (a subscription sign-in, a local server) and answer
// «Refresh models» themselves, connected or not.
const OWN_LIST = new Set(["github-copilot", "modal", "lmstudio", "ollama", "vllm", "qwen"])
// A sign-in that may give no list: signed in with none, its models are typed by hand.
const SIGN_IN_TYPED = new Set(["qwen"])
// A sign-in whose list its own plugin asks for (ChatGPT); with a key the list is asked here.
const SIGN_IN_LIST = new Set(["openai"])
const STORED = Schema.Array(ModelList.Listed)
const PREFIX = "list:"

export const ModelListsPlugin = define({
  id: "opencode.models.live",
  effect: Effect.fn(function* (ctx) {
    const bus = yield* Bus.Service
    const providers = yield* Provider.Service
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const lists = new Map<string, readonly ModelList.Listed[]>()
    for (const entry of (yield* ctx.storage.scan({ prefix: PREFIX, limit: 1000 })).entries) {
      const stored = Option.getOrUndefined(Schema.decodeUnknownOption(STORED)(entry.value))
      if (stored) lists.set(entry.key.slice(PREFIX.length), stored)
    }

    yield* ctx.integration.transform((integrations) => {
      for (const definition of ProviderDefinitions.all) {
        if (definition.env.length === 0) continue
        const integrationID = Integration.ID.make(definition.id)
        integrations.update(integrationID, (integration) => (integration.name = definition.name))
        integrations.method.update({ integrationID, method: { type: "key" } })
        integrations.method.update({ integrationID, method: { type: "env", names: environmentNames(definition) } })
      }
    })
    yield* ctx.provider.transform((editor) => {
      for (const definition of ProviderDefinitions.all) {
        const info = ProviderDefinitions.info(definition)
        editor.add({
          info: { ...info, integrationID: Integration.ID.make(definition.id) },
          models: built(info, lists.get(definition.id) ?? []),
        })
      }
    })

    // What each provider was last asked with (address and headers): a change asks again at once.
    const asked = new Map<string, string>()

    /** What asking for one provider's list may come to, besides a list: why there was nothing to ask. */
    type Skip = "own" | "unconnected" | "sign-in" | "manual" | "same"

    /**
     * Asks one provider for its list: whether the list changed, why it did not come (in words), or why
     * there was nothing to ask. A failed answer keeps the last list. Unless `again`, a provider already
     * asked at the same address with the same key is not asked.
     */
    const ask = Effect.fn("ModelListsPlugin.ask")(function* (
      definition: ProviderDefinitions.Definition,
      again: boolean,
    ): Effect.fn.Return<{ changed: boolean } | { error: string } | { skip: Skip }> {
      if (OWN_LIST.has(definition.id)) return { skip: "own" }
      const connection = yield* ctx.integration.connection.active(definition.id)
      const credential = connection
        ? yield* ctx.integration.connection.resolve(connection).pipe(Effect.orElseSucceed(() => undefined))
        : undefined
      if (!credential) return { skip: "unconnected" }
      // A subscription sign-in is its own plugin's business: the token is not an API key.
      if (credential.type !== "key") return { skip: "sign-in" }
      const request = ModelList.ask(
        definition,
        (yield* providers.get(Provider.ID.make(definition.id)))?.settings,
        credential.key,
      )
      if (!request) return { skip: "manual" }
      const signature = JSON.stringify([request.url, request.headers])
      if (!again && asked.get(definition.id) === signature) return { skip: "same" }
      asked.set(definition.id, signature)
      const answer = yield* http
        .execute(
          HttpClientRequest.get(request.url).pipe(
            HttpClientRequest.acceptJson,
            HttpClientRequest.setHeaders({ ...request.headers, "User-Agent": App.useragent(ctx.app) }),
          ),
        )
        .pipe(
          Effect.flatMap((response) => response.json),
          Effect.map((body) => ({ items: request.read(body) })),
          Effect.timeout("15 seconds"),
          Effect.catch((cause) =>
            Effect.logWarning("failed to list models", { provider: definition.id, cause }).pipe(
              Effect.as({ error: ModelListRefresh.reason(cause) }),
            ),
          ),
        )
      if ("error" in answer) return answer
      // An answer with nothing to read in it is no list: the last good one stays.
      if (!answer.items.length) return { error: BuffLocale.t("The provider's answer has no models in it.") }
      if (JSON.stringify(answer.items) === JSON.stringify(lists.get(definition.id))) return { changed: false }
      lists.set(definition.id, answer.items)
      yield* ctx.storage.set(PREFIX + definition.id, answer.items)
      return { changed: true }
    })

    const refresh = (again: boolean) =>
      Effect.forEach(ProviderDefinitions.all, (definition) => ask(definition, again), { concurrency: 4 }).pipe(
        Effect.flatMap((outcomes) =>
          outcomes.some((outcome) => "changed" in outcome && outcome.changed) ? ctx.provider.reload() : Effect.void,
        ),
      )

    const models = yield* Model.Service
    // A provider with no list to ask: its models are typed by hand (#1143).
    const manual = Effect.fn("ModelListsPlugin.manual")(function* () {
      const all = yield* models.all()
      const found: string[] = []
      for (const id of SIGN_IN_TYPED) {
        const connected = yield* ctx.integration.connection.active(id)
        if (connected && !all.some((model) => model.providerID === id)) found.push(id)
      }
      for (const definition of ProviderDefinitions.all) {
        if (OWN_LIST.has(definition.id)) continue
        const settings = (yield* providers.get(Provider.ID.make(definition.id)))?.settings
        if (!ModelList.ask(definition, settings, "")) found.push(definition.id)
      }
      return found
    })

    // «Refresh models» (#1143): one provider asked now. Its own plugin answers for a sign-in or a local server.
    yield* ModelListRefresh.answer({
      bus,
      accepts: (providerID) =>
        Effect.gen(function* () {
          if (OWN_LIST.has(providerID)) return false
          const connection = yield* ctx.integration.connection.active(providerID)
          if (!connection) return true
          if (!SIGN_IN_LIST.has(providerID)) return true
          const credential = yield* ctx.integration.connection
            .resolve(connection)
            .pipe(Effect.orElseSucceed(() => undefined))
          return credential?.type !== "oauth"
        }),
      refresh: (providerID) =>
        Effect.gen(function* () {
          const definition = ProviderDefinitions.all.find((item) => item.id === providerID)
          if (!definition) return BuffLocale.t("This provider's models are set in its own settings.")
          const outcome = yield* ask(definition, true)
          if ("error" in outcome) return outcome.error
          if ("changed" in outcome) {
            if (outcome.changed) yield* ctx.provider.reload()
            return undefined
          }
          if (outcome.skip === "unconnected" || outcome.skip === "own")
            return BuffLocale.t("The provider is not connected.")
          if (outcome.skip === "manual")
            return BuffLocale.t("This provider gives no list: its models are entered by hand.")
          return BuffLocale.t("This provider's list comes with its sign-in: connect it again to refresh.")
        }),
    })
    yield* ctx.rpc
      .register(BuffModelLists.Rpc, {
        refresh: (input) =>
          Effect.gen(function* () {
            const error = yield* ModelListRefresh.request(bus, input.providerID)
            if (error) return { error } satisfies BuffModelLists.Refreshed
            const all = yield* models.available()
            return {
              models: all.filter((model) => model.providerID === input.providerID).length,
            } satisfies BuffModelLists.Refreshed
          }).pipe(Effect.scoped),
        manual: () => manual(),
      })
      .pipe(Effect.orDie)

    // The window does not wait: lists arrive in the background. The first round waits a moment for the rest
    // of the plugins, the settings among them, so a key goes only to the address the person set. From then on
    // a key connected or switched, or an address changed, asks at once; and every list is asked again hourly.
    yield* Effect.gen(function* () {
      yield* Effect.sleep("2 seconds")
      yield* bus.subscribe([Credential.Event.Switched, Provider.Event.Updated]).pipe(
        Stream.runForEach(() => refresh(false)),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* refresh(false)
      yield* refresh(true).pipe(Effect.delay("1 hour"), Effect.forever)
    }).pipe(Effect.forkScoped)
  }),
})

function environmentNames(definition: ProviderDefinitions.Definition) {
  if (definition.id === Provider.ID.azure)
    return [...definition.env.filter((name) => name.endsWith("_API_KEY")), "AZURE_COGNITIVE_SERVICES_API_KEY"]
  // The definition names project, location, and the ADC credentials file path for Vertex. Those
  // configure Google auth rather than carrying a key, so only the Express Mode key may become a
  // credential; GoogleVertexPlugin handles activation.
  if (definition.id === Provider.ID.googleVertex) return ["GOOGLE_VERTEX_API_KEY"]
  if (definition.id === "cloudflare-workers-ai")
    return ["CLOUDFLARE_API_KEY", "CLOUDFLARE_WORKERS_AI_TOKEN", "CLOUDFLARE_API_TOKEN"]
  return [...definition.env]
}

// Models are built once per stored list and shared across Locations: Model materialization makes the mutable copies.
const models = new WeakMap<readonly ModelList.Listed[], readonly Model.Info[]>()

function built(provider: Provider.Info, items: readonly ModelList.Listed[]) {
  const cached = models.get(items)
  if (cached) return cached
  const result = items.map((item) => ModelList.model(provider, item))
  models.set(items, result)
  return result
}

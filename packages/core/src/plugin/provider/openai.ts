import type { IntegrationOAuthMethodRegistration } from "@opencode/plugin/effect/integration"
import { define } from "@opencode/plugin/effect/plugin"
import { Deferred, Effect, Option, Schedule, Schema, Semaphore, Stream } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import type { Server } from "node:http"
import { App } from "../../app.js"
import { Credential } from "../../credential.js"
import { Bus } from "../../bus.js"
import { Integration } from "../../integration.js"
import { Model } from "../../model.js"
import { ModelList } from "../../model-list.js"
import { ModelListRefresh } from "../../model-list-refresh.js"
import { OauthCallbackPage } from "../../oauth/page.js"
import { Provider } from "../../provider.js"
import { Variant } from "../../variant.js"
import type { PluginInternal } from "../internal.js"

const clientID = "app_EMoamEEZ73f0CkXaXp7hrann"
// Buff (#1177): вход через ChatGPT идёт под приложением opencode — и называет себя его именем.
const legacyOriginator = "opencode"
const issuer = "https://auth.openai.com"
const callbackPort = 1455
const callbackFallbackPort = 1457
const callbackBindAttempts = 10
const callbackBindRetryDelay = 200
const pollingSafetyMargin = 3000
const codexBaseURL = "https://chatgpt.com/backend-api/codex"
const browserMethodID = Integration.MethodID.make("chatgpt-browser")
const headlessMethodID = Integration.MethodID.make("chatgpt-headless")
// The subscription server lists the models of the account itself (#1142); it answers for a client version and leaves
// out what needs a newer one, so this names the release of OpenAI's own client the list was read against.
const codexClientVersion = "0.177.4"
// The server names the input window only; every model of the family writes up to this much.
const codexOutput = 128_000

/** One entry of the subscription server's list, as far as a chat needs it. */
const Listed = Schema.Struct({
  slug: Schema.String,
  display_name: Schema.optional(Schema.NullOr(Schema.String)),
  visibility: Schema.optional(Schema.NullOr(Schema.String)),
  context_window: Schema.optional(Schema.NullOr(Schema.Number)),
  supported_reasoning_levels: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct({ effort: Schema.String })))),
  input_modalities: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  additional_speed_tiers: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
})
type Listed = typeof Listed.Type
const ListResponse = Schema.Struct({ models: Schema.Array(Listed) })
const Stored = Schema.Array(Listed)
/** Where the last list the server sent is kept (#1143): the window opens on it, and it stays while the server is down. */
const STORED = "chatgpt-models"

/**
 * The window of a listed model: input as the server names it, output on top. A model it names no
 * window for gets the assumed one, marked so (#1143).
 */
function listedLimit(item: Listed, output: number) {
  if (!item.context_window) return { context: ModelList.ASSUMED_CONTEXT, output, assumed: true }
  return { context: item.context_window + output, input: item.context_window, output }
}

/** A model the server lists, whole from its answer. */
export function listedModel(item: Listed, draft: Model.MutableInfo, packageName: Model.Info["package"]) {
  draft.name = item.display_name || item.slug
  draft.package = packageName
  draft.capabilities = {
    tools: true,
    input: ["text", ...(item.input_modalities ?? []).filter((kind) => kind === "image")],
    output: ["text"],
  }
  draft.limit = listedLimit(item, codexOutput)
  draft.variants = [
    ...Variant.resolve(draft as Model.Info, [
      { type: "effort", values: (item.supported_reasoning_levels ?? []).map((level) => level.effort) },
    ]),
  ]
}

type Pkce = {
  verifier: string
  challenge: string
}

type TokenResponse = {
  id_token: string
  access_token: string
  refresh_token: string
  expires_in?: number
}

const Claims = Schema.fromJsonString(
  Schema.Struct({
    chatgpt_account_id: Schema.optional(Schema.String),
    organizations: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
    "https://api.openai.com/auth": Schema.optional(
      Schema.Struct({ chatgpt_account_id: Schema.optional(Schema.String) }),
    ),
  }),
)
const decodeClaims = Schema.decodeUnknownOption(Claims)

const browser = (app: App.Info) =>
  ({
    integrationID: Integration.ID.make("openai"),
    method: {
      id: browserMethodID,
      type: "oauth",
      label: "ChatGPT Pro/Plus (browser)",
    },
    authorize: () =>
      Effect.gen(function* () {
        const pkce = yield* Effect.promise(generatePKCE)
        const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)).buffer)
        const code = yield* Deferred.make<string, Error>()
        // Lazy so runtimes without a loopback listener (workerd) never evaluate node:http.
        const { createServer } = yield* Effect.promise(() => import("node:http"))
        const server = createServer((request, response) => {
          const url = new URL(request.url ?? "/", "http://localhost")
          if (url.pathname !== "/auth/callback") {
            response.writeHead(404).end("Not found")
            return
          }
          const error = url.searchParams.get("error_description") ?? url.searchParams.get("error")
          const value = url.searchParams.get("code")
          if (error) {
            Effect.runFork(Deferred.fail(code, new Error(error)))
            response
              .writeHead(400, { "Content-Type": "text/html" })
              .end(OauthCallbackPage.error(error, { provider: "ChatGPT" }))
            return
          }
          if (!value || url.searchParams.get("state") !== state) {
            const message = value ? "Invalid OAuth state" : "Missing authorization code"
            Effect.runFork(Deferred.fail(code, new Error(message)))
            response
              .writeHead(400, { "Content-Type": "text/html" })
              .end(OauthCallbackPage.error(message, { provider: "ChatGPT" }))
            return
          }
          Effect.runFork(Deferred.succeed(code, value))
          response
            .writeHead(200, { "Content-Type": "text/html" })
            .end(OauthCallbackPage.success({ provider: "ChatGPT" }))
        })
        const port = yield* listen(server)
        yield* Effect.addFinalizer(() => Effect.sync(() => server.close()))
        const redirect = `http://localhost:${port}/auth/callback`
        return {
          mode: "auto" as const,
          url: authorizeURL(redirect, pkce, state),
          instructions: "Complete authorization in your browser. This window will close automatically.",
          callback: Deferred.await(code).pipe(
            Effect.flatMap((value) => exchange(value, redirect, pkce, app)),
            Effect.map((tokens) => credential(browserMethodID, tokens)),
          ),
        }
      }),
    refresh: (value) => refresh(browserMethodID, value, app),
  }) satisfies IntegrationOAuthMethodRegistration

function listen(server: Server) {
  return bind(server, callbackPort).pipe(
    Effect.as(callbackPort),
    Effect.catchIf(addressInUse, () =>
      cancel(callbackPort).pipe(
        Effect.ignore,
        Effect.andThen(Effect.sleep(callbackBindRetryDelay)),
        Effect.andThen(bindWithRetry(server, callbackPort, callbackBindAttempts - 1)),
        Effect.as(callbackPort),
        Effect.catchIf(addressInUse, () =>
          bindWithRetry(server, callbackFallbackPort, callbackBindAttempts).pipe(
            Effect.as(callbackFallbackPort),
            Effect.catchIf(addressInUse, () =>
              Effect.fail(
                new Error(
                  `OpenAI browser login needs local port ${callbackPort} or ${callbackFallbackPort}, but both are already in use. Stop the processes using those ports or choose ChatGPT Pro/Plus (headless), then try again.`,
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  )
}

function bindWithRetry(server: Server, port: number, attempts: number): Effect.Effect<void, Error> {
  return bind(server, port).pipe(
    Effect.catchIf(
      (error) => addressInUse(error) && attempts > 1,
      () => Effect.sleep(callbackBindRetryDelay).pipe(Effect.andThen(bindWithRetry(server, port, attempts - 1))),
    ),
  )
}

function bind(server: Server, port: number) {
  return Effect.callback<void, Error>((resume) => {
    const onError = (error: Error) => resume(Effect.fail(error))
    server.once("error", onError)
    server.listen(port, "localhost", () => {
      server.off("error", onError)
      resume(Effect.void)
    })
  })
}

function cancel(port: number) {
  return Effect.tryPromise({
    try: (signal) =>
      fetch(`http://localhost:${port}/cancel`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
      }),
    catch: (cause) => cause,
  })
}

function addressInUse(error: Error) {
  return "code" in error && error.code === "EADDRINUSE"
}

const headless = (app: App.Info) =>
  ({
    integrationID: Integration.ID.make("openai"),
    method: {
      id: headlessMethodID,
      type: "oauth",
      label: "ChatGPT Pro/Plus (headless)",
    },
    authorize: () =>
      Effect.gen(function* () {
        const device = yield* request<{ device_auth_id: string; user_code: string; interval: string }>(
          `${issuer}/api/accounts/deviceauth/usercode`,
          {
            method: "POST",
            headers: headers("application/json", app),
            body: JSON.stringify({ client_id: clientID }),
          },
        )
        const interval = Math.max(Number.parseInt(device.interval) || 5, 1) * 1000
        return {
          mode: "auto" as const,
          url: `${issuer}/codex/device`,
          instructions: `Enter code: ${device.user_code}`,
          callback: Effect.gen(function* () {
            while (true) {
              const response = yield* Effect.tryPromise({
                try: (signal) =>
                  fetch(`${issuer}/api/accounts/deviceauth/token`, {
                    method: "POST",
                    headers: headers("application/json", app),
                    body: JSON.stringify({ device_auth_id: device.device_auth_id, user_code: device.user_code }),
                    signal,
                  }),
                catch: (cause) => cause,
              })
              if (response.ok) {
                const data = (yield* Effect.promise(() => response.json())) as {
                  authorization_code: string
                  code_verifier: string
                }
                return credential(
                  headlessMethodID,
                  yield* exchange(
                    data.authorization_code,
                    `${issuer}/deviceauth/callback`,
                    { verifier: data.code_verifier, challenge: "" },
                    app,
                  ),
                )
              }
              if (response.status !== 403 && response.status !== 404) {
                return yield* Effect.fail(new Error(`Device authorization failed: ${response.status}`))
              }
              yield* Effect.sleep(interval + pollingSafetyMargin)
            }
          }),
        }
      }),
    refresh: (value) => refresh(headlessMethodID, value, app),
  }) satisfies IntegrationOAuthMethodRegistration

export const OpenAIPlugin = define({
  id: "opencode.provider.openai",
  effect: Effect.fn(function* (ctx) {
    const bus = yield* Bus.Service
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const loading = Semaphore.makeUnsafe(1)
    let chatgpt: Credential.OAuth | undefined
    // What the subscription server offers this account, by model id: the last list it sent, kept in the database.
    // Until it has answered once nothing is offered.
    const byID = (items: readonly Listed[]) => new Map(items.map((item) => [item.slug, item]))
    const stored = Option.getOrUndefined(Schema.decodeUnknownOption(Stored)(yield* ctx.storage.get(STORED)))
    let listed: ReadonlyMap<string, Listed> | undefined = stored && byID(stored)

    const load = Effect.fn("OpenAIPlugin.load")(function* () {
      const connection = yield* ctx.integration.connection.active("openai")
      const credential = connection
        ? yield* ctx.integration.connection.resolve(connection).pipe(Effect.orElseSucceed(() => undefined))
        : undefined
      chatgpt =
        credential?.type === "oauth" &&
        (credential.methodID === browserMethodID || credential.methodID === headlessMethodID)
          ? credential
          : undefined
      if (!chatgpt) listed = undefined
    })

    /** Asks the subscription server for the account's list; the reason in words when it did not come. */
    const list = Effect.fn("OpenAIPlugin.list")(function* (): Effect.fn.Return<string | undefined> {
      if (!chatgpt) return undefined
      const account = chatgpt.metadata?.accountID
      const result = yield* http
        .execute(
          HttpClientRequest.get(`${codexBaseURL}/models`).pipe(
            HttpClientRequest.setUrlParam("client_version", codexClientVersion),
            HttpClientRequest.acceptJson,
            HttpClientRequest.bearerToken(chatgpt.access),
            HttpClientRequest.setHeaders({
              originator: legacyOriginator,
              "User-Agent": App.legacyUseragent(ctx.app),
              ...(typeof account === "string" ? { "chatgpt-account-id": account } : {}),
            }),
          ),
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(ListResponse)),
          Effect.timeout("15 seconds"),
          Effect.catch((cause) =>
            Effect.logWarning("failed to list ChatGPT models", { cause }).pipe(
              Effect.as({ error: ModelListRefresh.reason(cause) }),
            ),
          ),
        )
      if ("error" in result) return result.error
      const offered = result.models.filter((item) => (item.visibility ?? "list") === "list")
      listed = byID(offered)
      yield* ctx.storage.set(STORED, offered)
      return undefined
    })

    yield* ctx.integration.transform((editor) => {
      editor.method.update(browser(ctx.app))
      editor.method.update(headless(ctx.app))
    })
    yield* load()
    yield* ctx.provider.transform((providers) => {
      const item = providers.get(Provider.ID.openai)
      if (!item) return
      const account = chatgpt?.metadata?.accountID
      providers.update(item.provider.id, (provider) => {
        provider.settings = Provider.mergeOverlay(provider.settings, {
          transport: provider.settings?.transport ?? "websocket",
          ...(chatgpt ? { baseURL: codexBaseURL } : {}),
        })
        if (!chatgpt) return
        provider.headers = Provider.mergeHeaders(provider.headers, {
          originator: legacyOriginator,
          "x-codex-beta-features": "remote_compaction_v2",
          ...(typeof account === "string" ? { "chatgpt-account-id": account } : {}),
        })
      })
      for (const entry of listed?.values() ?? []) {
        if (!item.models.has(Model.ID.make(entry.slug)))
          providers.models.update(item.provider.id, entry.slug, (draft) =>
            listedModel(entry, draft, item.provider.package),
          )
        // The faster tier, where the server names it for the account: the same model on priority processing.
        const fast = `${entry.slug}-fast`
        if (!entry.additional_speed_tiers?.includes("fast") || item.models.has(Model.ID.make(fast))) continue
        providers.models.update(item.provider.id, fast, (draft) => {
          listedModel(entry, draft, item.provider.package)
          draft.modelID = Model.ID.make(entry.slug)
          draft.name = `${draft.name} Fast`
          draft.body = { service_tier: "priority" }
        })
      }
    })
    yield* ctx.model.transform((models) => {
      for (const model of models.list(Provider.ID.openai)) {
        // ChatGPT-plan tokens only authorize what the subscription server lists for the account, and the
        // subscription covers usage, so hide the rest and zero the cost.
        models.update(model.providerID, model.id, (draft) => {
          if (!chatgpt) return
          const entry = listed?.get(draft.modelID ?? draft.id)
          if (!entry) {
            draft.enabled = false
            return
          }
          // A copy on another processing tier goes only where the server names that tier for the account: it
          // names «fast» (priority processing) and nothing else, so a flex copy never goes.
          const tier = draft.body?.service_tier
          if (tier !== undefined && !(tier === "priority" && entry.additional_speed_tiers?.includes("fast"))) {
            draft.enabled = false
            return
          }
          const levels = entry.supported_reasoning_levels?.map((level) => level.effort)
          if (levels?.length) draft.variants = draft.variants.filter((variant) => levels.includes(variant.id))
          draft.cost = []
          draft.limit = listedLimit(entry, draft.limit.output || codexOutput)
        })
      }
    })
    yield* ctx.session.hook(
      "model.request",
      (evt) =>
        Effect.sync(() => {
          if (!chatgpt) return
          if (evt.baseURL && URL.canParse(evt.baseURL) && new URL(evt.baseURL).origin === "https://api.openai.com")
            evt.baseURL = codexBaseURL
          evt.headers.originator = legacyOriginator
          evt.headers["session-id"] = evt.sessionID
        }),
      { providerID: Provider.ID.openai },
    )
    const refresh = () =>
      loading.withPermit(
        load().pipe(
          Effect.andThen(list()),
          Effect.tap(() => ctx.provider.reload()),
        ),
      )
    // «Refresh models» (#1143) for a ChatGPT account; with an API key the model lists plugin answers.
    yield* ModelListRefresh.answer({
      bus,
      accepts: (providerID) => Effect.sync(() => providerID === Provider.ID.openai && chatgpt !== undefined),
      refresh: () => refresh(),
    })
    yield* bus.subscribe(Credential.Event.Switched).pipe(
      Stream.filter((event) => event.data.integrationID === Integration.ID.make("openai")),
      Stream.runForEach(refresh),
      Effect.forkScoped({ startImmediately: true }),
    )
    // Asked only while a ChatGPT account is connected; the window does not wait for the answer.
    yield* refresh().pipe(Effect.repeat(Schedule.spaced("1 hour")), Effect.forkScoped)
  }),
} satisfies PluginInternal.InternalPlugin)

function headers(contentType: string, app: App.Info) {
  return { "Content-Type": contentType, "User-Agent": App.legacyUseragent(app) }
}

function exchange(code: string, redirect: string, pkce: Pkce, app: App.Info) {
  return request<TokenResponse>(`${issuer}/oauth/token`, {
    method: "POST",
    headers: headers("application/x-www-form-urlencoded", app),
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect,
      client_id: clientID,
      code_verifier: pkce.verifier,
    }).toString(),
  })
}

function refresh(methodID: Integration.MethodID, value: Pick<Credential.OAuth, "refresh" | "metadata">, app: App.Info) {
  return request<TokenResponse>(`${issuer}/oauth/token`, {
    method: "POST",
    headers: headers("application/x-www-form-urlencoded", app),
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: value.refresh,
      client_id: clientID,
    }).toString(),
  }).pipe(
    Effect.map((tokens) => {
      const next = credential(methodID, tokens)
      return Credential.OAuth.make({ ...next, metadata: next.metadata ?? value.metadata })
    }),
  )
}

function request<A>(url: string, init: RequestInit) {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, { ...init, signal })
      if (!response.ok) throw new Error(`Request failed: ${response.status}`)
      return response.json() as Promise<A>
    },
    catch: (cause) => cause,
  })
}

function credential(methodID: Integration.MethodID, tokens: TokenResponse) {
  const accountID = extractAccountID(tokens)
  return Credential.OAuth.make({
    type: "oauth",
    methodID,
    refresh: tokens.refresh_token,
    access: tokens.access_token,
    expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
    metadata: accountID ? { accountID } : undefined,
  })
}

async function generatePKCE(): Promise<Pkce> {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(43)), (byte) => chars[byte % chars.length]).join("")
  const challenge = base64UrlEncode(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
  return { verifier, challenge }
}

function base64UrlEncode(buffer: ArrayBuffer) {
  return Buffer.from(buffer).toString("base64url")
}

function authorizeURL(redirect: string, pkce: Pkce, state: string) {
  return `${issuer}/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: clientID,
    redirect_uri: redirect,
    scope: "openid profile email offline_access",
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
    state,
    originator: legacyOriginator,
  })}`
}

function extractAccountID(tokens: TokenResponse) {
  return claim(tokens.id_token) ?? claim(tokens.access_token)
}

function claim(token: string) {
  const part = token.split(".")[1]
  if (!part) return
  const claims = Option.getOrUndefined(decodeClaims(Buffer.from(part, "base64url").toString()))
  if (!claims) return
  return (
    claims.chatgpt_account_id ??
    claims["https://api.openai.com/auth"]?.chatgpt_account_id ??
    claims.organizations?.[0]?.id
  )
}

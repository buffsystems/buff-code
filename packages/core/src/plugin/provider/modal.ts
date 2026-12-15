import { Effect, Option, Schema, Semaphore, Stream } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { Bus } from "../../bus.js"
import { IntegrationConnection } from "../../integration/connection.js"
import { Credential } from "../../credential.js"
import { Integration } from "../../integration.js"
import { ModalModels } from "../../modal/models.js"
import { ModelListRefresh } from "../../model-list-refresh.js"
import { BuffLocale } from "../../buff/locale.js"
import { Provider } from "../../provider.js"
import type { PluginInternal } from "../internal.js"

const providerID = Provider.ID.make("modal")
// The last list Modal gave and the address it came from (#1143).
const KEPT = "list"
const Kept = Schema.Struct({ baseURL: Schema.String, models: Schema.Array(Schema.Unknown) })

export const ModalPlugin = define({
  id: "opencode.provider.modal",
  effect: Effect.fn(function* (ctx) {
    const providers = yield* Provider.Service
    const bus = yield* Bus.Service
    const loading = Semaphore.makeUnsafe(1)
    const loaded: {
      baseURL?: string
      models?: ModalModels.Snapshot
      connection?: Effect.Success<ReturnType<typeof ctx.integration.connection.active>>
    } = {}

    // Why the last ask brought no list, in words for «Refresh models» (#1143).
    let failure: string | undefined
    // The last list is kept (#1143): it stands while Modal is unreachable, after a restart too.
    let kept = Option.getOrUndefined(Schema.decodeUnknownOption(Kept)(yield* ctx.storage.get(KEPT)))
    const load = Effect.fn("ModalPlugin.load")(function* () {
      const connection = yield* ctx.integration.connection.active("modal")
      const credential = connection
        ? yield* ctx.integration.connection.resolve(connection).pipe(Effect.orElseSucceed(() => undefined))
        : undefined
      const apiKey = credential?.type === "key" ? credential.key : process.env.MODAL_PROXY_TOKEN
      const provider = yield* providers.get(providerID)
      const baseURL = typeof provider?.settings?.baseURL === "string" ? provider.settings.baseURL : undefined
      failure = apiKey && baseURL ? undefined : BuffLocale.t("The provider is not connected.")
      if (!apiKey || !baseURL) {
        loaded.baseURL = undefined
        loaded.models = undefined
        loaded.connection = undefined
        return
      }
      const remote = yield* Effect.tryPromise({
        try: () => ModalModels.load(baseURL, apiKey),
        catch: (cause) => cause,
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("failed to sync Modal models", { cause }).pipe(
            Effect.tap(() => Effect.sync(() => (failure = ModelListRefresh.reason(cause)))),
            Effect.as(undefined),
          ),
        ),
      )
      if (
        IntegrationConnection.key(connection) !==
        IntegrationConnection.key(yield* ctx.integration.connection.active("modal"))
      )
        return
      const previous = loaded.baseURL === baseURL ? loaded.models : undefined
      loaded.baseURL = baseURL
      loaded.connection = connection
      loaded.models = remote ?? previous ?? (kept?.baseURL === baseURL ? ModalModels.parse(kept.models) : undefined)
      if (!remote) return
      kept = { baseURL, models: remote }
      yield* ctx.storage.set(KEPT, { baseURL, models: [...remote] } as Schema.Json)
    })

    yield* ctx.provider.transform((evt) => {
      const item = evt.get(providerID)
      if (!item) return
      if (!loaded.models || !loaded.baseURL) return
      evt.add({
        info: item.provider,
        models: Array.from(
          ModalModels.derive(loaded.baseURL, loaded.models, Array.from(item.models.values())).values(),
        ),
        sourceConnection: loaded.connection,
      })
    })
    const refresh = () => loading.withPermit(load().pipe(Effect.andThen(ctx.provider.reload())))
    // «Refresh models» (#1143): Modal asked now; the reason in words when its list did not come.
    yield* ModelListRefresh.answer({
      bus,
      accepts: (id) => Effect.succeed(id === providerID),
      refresh: () => refresh().pipe(Effect.map(() => failure)),
    })
    yield* bus.subscribe(Credential.Event.Switched).pipe(
      Stream.filter((event) => event.data.integrationID === Integration.ID.make("modal")),
      Stream.runForEach(refresh),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* refresh().pipe(Effect.forkScoped)
  }),
} satisfies PluginInternal.InternalPlugin)

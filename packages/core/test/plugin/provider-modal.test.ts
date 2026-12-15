import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ModelListsPlugin } from "@opencode/core/plugin/model-lists"
import { ModalPlugin } from "@opencode/core/plugin/provider/modal"
import { Provider } from "@opencode/core/provider"
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

// The definitions come from the model lists plugin; its own asking is not under test here.
const nothing = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }))),
)

describe("ModalPlugin (#1143)", () => {
  it.live("Modal unreachable at start: the list it last gave is there", () =>
    Effect.gen(function* () {
      const plugin = yield* Plugin.Service
      const providers = yield* Provider.Service
      const models = yield* Model.Service
      const credentials = yield* Credential.Service
      const providerID = Provider.ID.make("modal")
      const modelID = Model.ID.make("zai-org/GLM-5.1")
      const server = Bun.serve({
        port: 0,
        fetch: () =>
          Response.json({
            data: [{ id: "zai-org/GLM-5.1", name: "GLM 5.1", context_length: 202_752, output_modalities: ["text"] }],
          }),
      })
      const baseURL = `${server.url.origin}/v1`

      yield* ModelListsPlugin.effect(yield* PluginHost.make(plugin, ModelListsPlugin.id)).pipe(
        Effect.provideService(HttpClient.HttpClient, nothing),
      )
      const address = yield* PluginHost.make(plugin, "address")
      yield* address.provider.transform((editor) =>
        editor.update(providerID, (provider) => {
          provider.settings = Provider.mergeOverlay(provider.settings, { baseURL })
        }),
      )
      yield* credentials.create({
        integrationID: Integration.ID.make("modal"),
        value: Credential.Key.make({ type: "key", key: "dummy" }),
      })

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* ModalPlugin.effect(yield* PluginHost.make(plugin, ModalPlugin.id))
          yield* eventually(models.get(providerID, modelID), (item) => item !== undefined)
        }),
      )
      yield* Effect.promise(() => server.stop(true))
      expect(yield* models.get(providerID, modelID)).toBeUndefined()

      yield* ModalPlugin.effect(yield* PluginHost.make(plugin, ModalPlugin.id))
      const model = yield* eventually(models.get(providerID, modelID), (item) => item !== undefined)
      expect(model).toMatchObject({ name: "GLM 5.1", limit: { context: 202_752 } })
      expect((yield* providers.available()).map((item) => item.id)).toContain(providerID)
    }),
  )
})

function eventually<A>(effect: Effect.Effect<A>, predicate: (value: A) => boolean, remaining = 2000) {
  return Effect.gen(function* (): Effect.fn.Return<A> {
    const value = yield* effect
    if (predicate(value) || remaining === 0) return value
    yield* Effect.promise(() => Bun.sleep(1))
    return yield* eventually(effect, predicate, remaining - 1)
  })
}

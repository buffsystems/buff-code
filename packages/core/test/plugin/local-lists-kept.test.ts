// A local server's last list is kept in the database (autonomous-dev/cloud-front#1143): stopped, it shows
// the list it last gave, like every other provider.
import { Config } from "@opencode/core/config"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { make as lmstudio } from "@opencode/core/plugin/provider/lmstudio"
import { make as ollama } from "@opencode/core/plugin/provider/ollama"
import { make as vllm } from "@opencode/core/plugin/provider/vllm"
import { Provider } from "@opencode/core/provider"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(Layer.merge(PluginTestLayer, Config.testLayer()))

const servers = {
  ollama: {
    make: ollama,
    id: "opencode.provider.ollama",
    answer: async (request: Request) =>
      request.method === "GET"
        ? Response.json({
            models: [
              {
                name: "qwen3:8b",
                model: "qwen3:8b",
                modified_at: "2026-01-01T00:00:00Z",
                size: 1,
                digest: "d1",
                details: { format: "gguf", family: "qwen3", parameter_size: "8B", quantization_level: "Q4" },
              },
            ],
          })
        : Response.json({
            capabilities: ["completion", "tools"],
            license: "a long licence text that has no business in the database",
            model_info: { "qwen3.context_length": 40_960, "general.architecture": "qwen3" },
          }),
    model: "qwen3:8b",
    context: 40_960,
  },
  lmstudio: {
    make: lmstudio,
    id: "opencode.provider.lmstudio",
    answer: async () =>
      Response.json({
        models: [
          {
            type: "llm",
            key: "qwen3-8b",
            display_name: "Qwen3 8B",
            loaded_instances: [],
            max_context_length: 32_768,
          },
        ],
      }),
    model: "qwen3-8b",
    context: 32_768,
  },
  vllm: {
    make: vllm,
    id: "opencode.provider.vllm",
    answer: async (request: Request) =>
      new URL(request.url).pathname === "/health"
        ? new Response(null, { status: 200 })
        : Response.json({ object: "list", data: [{ id: "qwen3-8b", owned_by: "vllm", max_model_len: 16_384 }] }),
    model: "qwen3-8b",
    context: 16_384,
  },
}

/** An address nothing answers on: a port that was free a moment ago. */
const stopped = () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response(null) })
  const origin = server.url.origin
  server.stop(true)
  return origin
}

describe("a local server's last list (#1143)", () => {
  for (const [name, server] of Object.entries(servers)) {
    it.live(`${name}: stopped, it still shows the list it last gave`, () =>
      Effect.gen(function* () {
        const plugin = yield* Plugin.Service
        const providers = yield* Provider.Service
        const models = yield* Model.Service
        const providerID = Provider.ID.make(name)
        const modelID = Model.ID.make(server.model)
        const running = Bun.serve({ port: 0, fetch: server.answer })

        // The server answers once; then the service stops, and the server with it.
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* server.make(running.url.origin, "1 hour").effect(yield* PluginHost.make(plugin, server.id))
            yield* eventually(models.get(providerID, modelID), (item) => item !== undefined)
          }),
        )
        yield* Effect.promise(() => running.stop(true))
        expect(yield* models.get(providerID, modelID)).toBeUndefined()

        // Started again with nothing answering: the list it last gave is there.
        yield* server.make(stopped(), "1 hour").effect(yield* PluginHost.make(plugin, server.id))
        const model = yield* eventually(models.get(providerID, modelID), (item) => item !== undefined)
        expect(model?.limit.context).toBe(server.context)
        expect((yield* providers.available()).map((item) => item.id)).toContain(providerID)
      }),
    )
  }
})

function eventually<A>(effect: Effect.Effect<A>, predicate: (value: A) => boolean, remaining = 2000) {
  return Effect.gen(function* (): Effect.fn.Return<A> {
    const value = yield* effect
    if (predicate(value) || remaining === 0) return value
    yield* Effect.promise(() => Bun.sleep(1))
    return yield* eventually(effect, predicate, remaining - 1)
  })
}

import { describe, expect, test } from "bun:test"
import { ModelList } from "@opencode/core/model-list"
import { Provider } from "@opencode/core/provider"
import { ProviderDefinitions } from "@opencode/core/provider-definitions"

const compatible = ProviderDefinitions.info({
  id: "acme",
  name: "Acme",
  npm: "@ai-sdk/openai-compatible",
  api: "https://acme.test/v1",
  env: ["ACME_API_KEY"],
})

describe("reading a provider's answer (#1143)", () => {
  test("an OpenAI-shaped list: ids only, nothing else said", () => {
    expect(
      ModelList.openai({ object: "list", data: [{ id: "gpt-6", created: 1_790_000_000, owned_by: "system" }] }),
    ).toEqual([{ id: "gpt-6", released: 1_790_000_000_000 }])
  })

  test("OpenRouter's list: window, output ceiling, prices per token, modalities, tools and thinking", () => {
    const [item] = ModelList.openai({
      data: [
        {
          id: "deepseek/deepseek-v4.1-flash",
          name: "DeepSeek: V4.1 Flash",
          created: 1_792_000_000,
          context_length: 1_048_576,
          architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
          pricing: { prompt: "0.0000001", completion: "0.0000004", input_cache_read: "0.00000001" },
          top_provider: { max_completion_tokens: 65_536 },
          supported_parameters: ["tools", "reasoning"],
        },
      ],
    })
    expect(item).toEqual({
      id: "deepseek/deepseek-v4.1-flash",
      name: "DeepSeek: V4.1 Flash",
      released: 1_792_000_000_000,
      context: 1_048_576,
      output: 65_536,
      cost: { input: 0.1, output: 0.4, cacheRead: 0.01 },
      images: true,
      tools: true,
      reasoning: true,
    })
  })

  test("a free model is priced at zero; a list that says nothing about price gives none", () => {
    const [free, silent] = ModelList.openai({
      data: [{ id: "free", pricing: { prompt: "0", completion: "0" } }, { id: "silent" }],
    })
    expect(free.cost).toEqual({ input: 0, output: 0 })
    expect(silent.cost).toBeUndefined()
  })

  test("OpenRouter says no thinking and no tools by leaving them out of the parameters", () => {
    const [item] = ModelList.openai({ data: [{ id: "plain", supported_parameters: ["temperature"] }] })
    expect(item).toMatchObject({ tools: false, reasoning: false })
  })

  test("other gateways' fields: Groq, Mistral, Together, Vercel, Venice, vLLM", () => {
    expect(
      ModelList.openai({
        data: [
          { id: "groq", context_window: 131_072, max_completion_tokens: 32_768 },
          {
            id: "mistral",
            name: "Mistral Large",
            max_context_length: 256_000,
            capabilities: { completion_chat: true, function_calling: true, vision: false },
          },
          {
            id: "vercel",
            type: "language",
            context_window: 400_000,
            max_tokens: 128_000,
            tags: ["reasoning", "tool-use", "vision"],
            pricing: { input: "0.00000125", output: "0.00001" },
          },
          {
            id: "venice",
            type: "text",
            model_spec: {
              name: "Venice Large",
              availableContextTokens: 131_072,
              capabilities: { supportsFunctionCalling: true, supportsVision: true, supportsReasoning: false },
              pricing: { input: { usd: 0.7 }, output: { usd: 2.8 } },
            },
          },
          { id: "vllm", max_model_len: 32_768 },
        ],
      }),
    ).toEqual([
      { id: "groq", context: 131_072, output: 32_768 },
      { id: "mistral", name: "Mistral Large", context: 256_000, images: false, tools: true },
      {
        id: "vercel",
        context: 400_000,
        output: 128_000,
        cost: { input: 1.25, output: 10 },
        images: true,
        tools: true,
        reasoning: true,
      },
      {
        id: "venice",
        name: "Venice Large",
        context: 131_072,
        cost: { input: 0.7, output: 2.8 },
        images: true,
        tools: true,
        reasoning: false,
      },
      { id: "vllm", context: 32_768 },
    ])
  })

  test("Together's bare array with prices per million, and what is not for chat stays out", () => {
    expect(
      ModelList.openai([
        {
          id: "chat",
          type: "chat",
          display_name: "Chat",
          context_length: 131_072,
          pricing: { input: 0.88, output: 0.88 },
        },
        { id: "embed", type: "embedding" },
        { id: "image", type: "image" },
      ]),
    ).toEqual([{ id: "chat", name: "Chat", context: 131_072, cost: { input: 0.88, output: 0.88 } }])
  })

  test("a model that writes pictures as well as text says so", () => {
    const [item] = ModelList.openai({
      data: [
        { id: "both", architecture: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] } },
      ],
    })
    expect(item).toEqual({ id: "both", images: true, draws: true })
    expect(ModelList.model(compatible, item).capabilities.output).toEqual(["text", "image"])
  })

  test("a list a model only writes pictures in, or one Mistral marks as not for chat, stays out", () => {
    expect(
      ModelList.openai({
        data: [
          { id: "draws", architecture: { input_modalities: ["text"], output_modalities: ["image"] } },
          { id: "ocr", capabilities: { completion_chat: false } },
          { id: "kept" },
        ],
      }).map((item) => item.id),
    ).toEqual(["kept"])
  })

  test("an answer that is no list reads as nothing", () => {
    expect(ModelList.openai({ error: "nope" })).toEqual([])
    expect(ModelList.openai(null)).toEqual([])
    expect(ModelList.openai({ data: [{ name: "no id" }, { id: "" }] })).toEqual([])
  })

  test("DeepSeek's list: the window counts input and output, and its own thinking levels", () => {
    expect(
      ModelList.openai({
        data: [
          {
            id: "deepseek-v4",
            name: "DeepSeek V4",
            context_window: 1_000_000,
            max_output_tokens: 384_000,
            input_modalities: ["text"],
            output_modalities: ["text"],
            effort: { supported_levels: ["high", "max"], default_level: "high" },
          },
        ],
      }),
    ).toEqual([
      {
        id: "deepseek-v4",
        name: "DeepSeek V4",
        context: 1_000_000,
        output: 384_000,
        images: false,
        efforts: ["high", "max"],
        reasoning: true,
      },
    ])
  })

  test("xAI's list: prices in cents per 100 million tokens, and its thinking levels", () => {
    expect(
      ModelList.openai({
        data: [
          {
            id: "grok-5",
            created: 1_790_000_000,
            context_length: 2_000_000,
            prompt_text_token_price: 20_000,
            cached_prompt_text_token_price: 5_000,
            completion_text_token_price: 150_000,
            capabilities: { reasoning_effort: ["low", "high"] },
          },
        ],
      }),
    ).toEqual([
      {
        id: "grok-5",
        released: 1_790_000_000_000,
        context: 2_000_000,
        cost: { input: 2, output: 15, cacheRead: 0.5 },
        efforts: ["low", "high"],
        reasoning: true,
      },
    ])
  })

  test("OpenRouter's own thinking levels are the model's levels", () => {
    const [item] = ModelList.openai({
      data: [{ id: "r", supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["minimal", "high"] } }],
    })
    expect(item).toMatchObject({ efforts: ["minimal", "high"], reasoning: true })
  })

  test("Cohere's list: chat models by name, with their window", () => {
    expect(
      ModelList.cohere({
        models: [
          {
            name: "command-a",
            endpoints: ["chat", "generate"],
            context_length: 256_000,
            features: ["tools", "vision"],
          },
          { name: "embed-v5", endpoints: ["embed"], context_length: 512 },
        ],
      }),
    ).toEqual([{ id: "command-a", context: 256_000, tools: true, images: true }])
  })

  test("Anthropic's list: name, date, sizes, picture input and thinking levels when it names them", () => {
    expect(
      ModelList.anthropic({
        data: [
          {
            type: "model",
            id: "claude-sonnet-6",
            display_name: "Claude Sonnet 6",
            created_at: "2026-09-01T00:00:00Z",
            max_input_tokens: 1_000_000,
            max_tokens: 64_000,
            capabilities: {
              image_input: { supported: true },
              effort: {
                low: { supported: true },
                medium: { supported: true },
                high: { supported: true },
                max: { supported: false },
              },
            },
          },
          { type: "model", id: "claude-old", max_input_tokens: 0, max_tokens: null },
        ],
      }),
    ).toEqual([
      {
        id: "claude-sonnet-6",
        name: "Claude Sonnet 6",
        released: Date.parse("2026-09-01T00:00:00Z"),
        context: 1_000_000,
        input: 1_000_000,
        output: 64_000,
        images: true,
        efforts: ["low", "medium", "high"],
        reasoning: true,
      },
      { id: "claude-old" },
    ])
  })

  test("Anthropic's older answer: name and date only", () => {
    expect(
      ModelList.anthropic({
        data: [
          { type: "model", id: "claude-haiku-5", display_name: "Claude Haiku 5", created_at: "2026-06-01T00:00:00Z" },
        ],
        has_more: false,
      }),
    ).toEqual([{ id: "claude-haiku-5", name: "Claude Haiku 5", released: Date.parse("2026-06-01T00:00:00Z") }])
  })

  test("Gemini's list: only what writes text, with its sizes and whether it thinks", () => {
    expect(
      ModelList.google({
        models: [
          {
            name: "models/gemini-3-pro",
            displayName: "Gemini 3 Pro",
            inputTokenLimit: 1_048_576,
            outputTokenLimit: 65_536,
            supportedGenerationMethods: ["generateContent", "countTokens"],
            thinking: true,
          },
          { name: "models/text-embedding-005", supportedGenerationMethods: ["embedContent"] },
        ],
      }),
    ).toEqual([
      {
        id: "gemini-3-pro",
        name: "Gemini 3 Pro",
        context: 1_048_576,
        input: 1_048_576,
        output: 65_536,
        reasoning: true,
      },
    ])
  })
})

describe("a model from a listed entry (#1143)", () => {
  test("what the provider said is the model; the price is the provider's", () => {
    const model = ModelList.model(compatible, {
      id: "big",
      name: "Big",
      released: 1_000,
      context: 1_000_000,
      output: 64_000,
      cost: { input: 1, output: 2, cacheRead: 0.1 },
      images: false,
      tools: true,
    })
    expect(model).toMatchObject({
      id: "big",
      modelID: "big",
      providerID: "acme",
      name: "Big",
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      time: { released: 1_000 },
      cost: [{ input: 1, output: 2, cache: { read: 0.1, write: 0 } }],
      limit: { context: 1_000_000, output: 64_000 },
      settings: { provider: "acme" },
      enabled: true,
      status: "active",
    })
    // The provider names no family, and none is made up (#1143).
    expect(model.family).toBeUndefined()
    expect(model.limit.assumed).toBeUndefined()
  })

  test("no window sent: 500 000 is assumed and says so; no price sent: there is none", () => {
    const model = ModelList.model(compatible, { id: "quiet" })
    expect(model.limit).toEqual({ context: 500_000, output: 32_000, assumed: true })
    expect(model.cost).toEqual([])
    expect(model.name).toBe("quiet")
    expect(model.time.released).toBe(0)
  })

  test("thinking levels: the provider's own, none when it says the model does not think, else the default set", () => {
    const named = ModelList.model(compatible, { id: "named", efforts: ["low", "high"] })
    expect(named.variants.map((variant) => String(variant.id))).toEqual(["low", "high"])
    expect(ModelList.model(compatible, { id: "plain", reasoning: false }).variants).toEqual([])
    const silent = ModelList.model(compatible, { id: "silent" })
    expect(silent.variants.map((variant) => String(variant.id))).toEqual(["low", "medium", "high"])
  })

  test("a model whose output ceiling exceeds an assumed window keeps the ceiling it was told", () => {
    expect(ModelList.model(compatible, { id: "m", output: 8_000 }).limit).toEqual({
      context: 500_000,
      output: 8_000,
      assumed: true,
    })
  })

  test("a provider with its own package sends no openai-compatible provider name", () => {
    const anthropic = ProviderDefinitions.info({
      id: "anthropic",
      name: "Anthropic",
      npm: "@ai-sdk/anthropic",
      env: [],
    })
    expect(ModelList.model(anthropic, { id: "claude" }).settings).toBeUndefined()
    expect(anthropic.package).toBe("@opencode/ai/providers/anthropic")
    expect(Provider.ID.make("anthropic")).toBe(anthropic.id)
  })
})

describe("where a provider's list is asked for (#1143)", () => {
  const definition = (npm: string, id = "acme", api?: string) => ({
    id,
    name: id,
    npm,
    ...(api ? { api } : {}),
    env: [],
  })

  test("an OpenAI-shaped provider: its address and the key as a bearer token", () => {
    const ask = ModelList.ask(definition("@ai-sdk/openai-compatible", "acme", "https://acme.test/v1/"), undefined, "k")
    expect(ask).toMatchObject({ url: "https://acme.test/v1/models", headers: { Authorization: "Bearer k" } })
    expect(ask?.read({ data: [{ id: "a" }] })).toEqual([{ id: "a" }])
  })

  test("an address set in the configuration wins over the definition's", () => {
    expect(ModelList.ask(definition("@ai-sdk/openai", "openai"), { baseURL: "https://proxy.test/v1" }, "k")?.url).toBe(
      "https://proxy.test/v1/models",
    )
  })

  test("providers whose definition names no address are asked where their API lives", () => {
    expect(ModelList.ask(definition("@ai-sdk/openai", "openai"), undefined, "k")?.url).toBe(
      "https://api.openai.com/v1/models",
    )
    expect(ModelList.ask(definition("@ai-sdk/anthropic", "anthropic"), undefined, "k")).toMatchObject({
      url: "https://api.anthropic.com/v1/models?limit=1000",
      headers: { "x-api-key": "k", "anthropic-version": "2023-06-01" },
    })
    expect(ModelList.ask(definition("@ai-sdk/google", "google"), undefined, "k")).toMatchObject({
      url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
      headers: { "x-goog-api-key": "k" },
    })
    expect(ModelList.ask(definition("@ai-sdk/cohere", "cohere"), undefined, "k")?.url).toBe(
      "https://api.cohere.com/v1/models?endpoint=chat&page_size=1000",
    )
  })

  test("an address with a variable takes it from the environment; without it there is nothing to ask", () => {
    const templated = definition("@ai-sdk/openai-compatible", "acme", "https://${ACME_TEST_ACCOUNT}.acme.test/v1")
    expect(ModelList.ask(templated, undefined, "k")).toBeUndefined()
    process.env.ACME_TEST_ACCOUNT = "team"
    try {
      expect(ModelList.ask(templated, undefined, "k")?.url).toBe("https://team.acme.test/v1/models")
    } finally {
      delete process.env.ACME_TEST_ACCOUNT
    }
  })

  test("a provider without a list this product can read is not asked", () => {
    expect(ModelList.ask(definition("@ai-sdk/amazon-bedrock", "amazon-bedrock"), undefined, "k")).toBeUndefined()
    expect(ModelList.ask(definition("@ai-sdk/openai-compatible", "nowhere"), undefined, "k")).toBeUndefined()
  })

  test("OpenAI's own API keeps only its chat models; a proxy and the other providers keep all (#1143)", () => {
    const kept = [
      "gpt-4o",
      "gpt-4o-2024-08-06",
      "gpt-4o-mini",
      "gpt-4.1",
      "gpt-4.1-nano",
      "gpt-4-turbo",
      "gpt-3.5-turbo",
      "gpt-5",
      "gpt-5-mini",
      "gpt-5-codex",
      "gpt-5-pro",
      "gpt-5-chat-latest",
      "o1",
      "o1-pro",
      "o3",
      "o3-mini",
      "o4-mini",
      "chatgpt-4o-latest",
    ]
    const dropped = [
      "gpt-4o-audio-preview",
      "gpt-audio-mini",
      "gpt-4o-realtime-preview",
      "gpt-realtime",
      "gpt-4o-mini-tts",
      "gpt-4o-transcribe",
      "gpt-4o-transcribe-diarize",
      "gpt-4o-search-preview",
      "gpt-5-search-api",
      "gpt-image-1",
      "chatgpt-image-latest",
      "gpt-3.5-turbo-instruct",
      "o3-deep-research",
      "o4-mini-deep-research",
      "text-embedding-3-large",
      "omni-moderation-latest",
      "dall-e-3",
      "whisper-1",
      "tts-1-hd",
      "davinci-002",
      "babbage-002",
      "sora-2",
      "computer-use-preview",
      "codex-mini-latest",
      "ft:gpt-4o-mini:acme::abc123",
    ]
    const body = {
      object: "list",
      data: [...kept, ...dropped].map((id) => ({ id, object: "model", owned_by: "openai" })),
    }
    const read = (ask: ModelList.Ask | undefined) => ask?.read(body).map((item) => item.id)
    expect(read(ModelList.ask(definition("@ai-sdk/openai", "openai"), undefined, "k"))).toEqual(kept)
    // Behind a proxy the server is someone else's: its list is taken whole.
    expect(
      read(ModelList.ask(definition("@ai-sdk/openai", "openai"), { baseURL: "https://proxy.test/v1" }, "k")),
    ).toHaveLength(kept.length + dropped.length)
    expect(
      read(ModelList.ask(definition("@ai-sdk/openai-compatible", "acme", "https://acme.test/v1"), undefined, "k")),
    ).toHaveLength(kept.length + dropped.length)
  })
})

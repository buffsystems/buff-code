export * as ModelList from "./model-list.js"

import { Schema } from "effect"
import { Money } from "@opencode/schema/money"
import { Model } from "./model.js"
import { Provider } from "./provider.js"
import type { ProviderDefinitions } from "./provider-definitions.js"
import { Variant } from "./variant.js"

/**
 * A provider's own model list (autonomous-dev/cloud-front#1143): what its list endpoint says about
 * each model, in one shape whatever the provider. What it does not say stays out — no window, no
 * price, no thinking levels are invented here; `model()` decides what an unsaid value becomes.
 */
export const Listed = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  /** Release time, ms since the epoch. */
  released: Schema.optional(Schema.Number),
  /** The whole window in tokens. */
  context: Schema.optional(Schema.Number),
  /** The input part of the window, where the provider names it apart. */
  input: Schema.optional(Schema.Number),
  output: Schema.optional(Schema.Number),
  /** USD per million tokens. */
  cost: Schema.optional(
    Schema.Struct({
      input: Schema.Number,
      output: Schema.Number,
      cacheRead: Schema.optional(Schema.Number),
      cacheWrite: Schema.optional(Schema.Number),
    }),
  ),
  images: Schema.optional(Schema.Boolean),
  /** Whether the model also writes pictures. */
  draws: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Boolean),
  /** Whether the model thinks, when the provider says so either way. */
  reasoning: Schema.optional(Schema.Boolean),
  /** The thinking levels the provider names for the model. */
  efforts: Schema.optional(Schema.Array(Schema.String)),
})
export type Listed = typeof Listed.Type

/** The window a model gets when its provider names none: the person is offered to set the real one. */
export const ASSUMED_CONTEXT = 500_000
/** The output ceiling a model gets when its provider names none (`Model.Info.default`). */
const DEFAULT_OUTPUT = 32_000

type Raw = Record<string, unknown>
const record = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value)
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined)
const tokens = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : undefined
const flag = (value: unknown) => (typeof value === "boolean" ? value : undefined)
const nested = (value: unknown, ...path: string[]) =>
  path.reduce<unknown>((current, key) => (record(current) ? current[key] : undefined), value)

/** Drops what nobody said, so a stored entry holds only the provider's words. */
function said(item: { [K in keyof Listed]: Listed[K] | undefined }): Listed {
  return Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) as Listed
}

/** A unix time in seconds, or an ISO date, as ms since the epoch. */
function time(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value * 1000
  const parsed = typeof value === "string" ? Date.parse(value) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

/**
 * Prices as the OpenAI-shaped lists write them. Strings are USD per token (OpenRouter, Vercel);
 * numbers are USD per million (Together); Venice wraps them as `{ usd }` per million; xAI writes
 * USD cents per 100 million tokens in its own fields.
 */
function price(item: Raw): Listed["cost"] {
  const xai = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value / 10_000 : undefined)
  if (item.prompt_text_token_price !== undefined || item.completion_text_token_price !== undefined) {
    const input = xai(item.prompt_text_token_price)
    const output = xai(item.completion_text_token_price)
    if (input === undefined || output === undefined) return undefined
    const cacheRead = xai(item.cached_prompt_text_token_price)
    return { input, output, ...(cacheRead !== undefined ? { cacheRead } : {}) }
  }
  const pricing = record(item.pricing) ? item.pricing : nested(item, "model_spec", "pricing")
  if (!record(pricing)) return undefined
  const perMillion = (value: unknown) => {
    if (record(value)) return perMillion(value.usd)
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
    const number = typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
    return Number.isFinite(number) && number >= 0 ? Math.round(number * 1_000_000 * 1e6) / 1e6 : undefined
  }
  const input = perMillion(pricing.prompt ?? pricing.input)
  const output = perMillion(pricing.completion ?? pricing.output)
  if (input === undefined || output === undefined) return undefined
  const cacheRead = perMillion(pricing.input_cache_read ?? pricing.cache_input)
  const cacheWrite = perMillion(pricing.input_cache_write)
  return {
    input,
    output,
    ...(cacheRead !== undefined ? { cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
  }
}

/** Kinds a list names for what is not a chat model: embeddings, pictures, speech. */
const CHAT_TYPES = new Set(["chat", "language", "text", "code", "llm"])

/** Whether an OpenAI-shaped entry is for chat, by what the list itself says. */
function chat(item: Raw) {
  const type = text(item.type)
  // Mistral calls every model `base` or `fine-tuned`; its capabilities say what is for chat.
  if (type && type !== "base" && type !== "fine-tuned" && !CHAT_TYPES.has(type)) return false
  if (flag(nested(item, "capabilities", "completion_chat")) === false) return false
  const output =
    strings(nested(item, "architecture", "output_modalities")) ??
    strings(item.output_modalities) ??
    strings(nested(item, "modalities", "output"))
  return !output || output.includes("text")
}

/**
 * An OpenAI-shaped list — `{ data: [...] }` or a bare array — with whatever each provider adds:
 * OpenRouter, Vercel, Groq, Mistral, Together, Venice, DeepSeek, xAI, vLLM, LiteLLM.
 */
export function openai(body: unknown): Listed[] {
  const data = Array.isArray(body) ? body : record(body) && Array.isArray(body.data) ? body.data : []
  return data.flatMap((item): Listed[] => {
    if (!record(item) || !text(item.id) || !chat(item)) return []
    const spec = record(item.model_spec) ? item.model_spec : {}
    const capabilities = record(item.capabilities) ? item.capabilities : {}
    const specCapabilities = record(spec.capabilities) ? spec.capabilities : {}
    const parameters = strings(item.supported_parameters)
    const tags = strings(item.tags)
    const input =
      strings(nested(item, "architecture", "input_modalities")) ??
      strings(item.input_modalities) ??
      strings(nested(item, "modalities", "input"))
    const output =
      strings(nested(item, "architecture", "output_modalities")) ??
      strings(item.output_modalities) ??
      strings(nested(item, "modalities", "output"))
    const efforts =
      strings(nested(item, "reasoning", "supported_efforts")) ??
      strings(nested(item, "effort", "supported_levels")) ??
      strings(capabilities.reasoning_effort) ??
      strings(specCapabilities.reasoningEffortOptions)
    return [
      said({
        id: text(item.id)!,
        name: text(item.name) ?? text(item.display_name) ?? text(spec.name),
        released: time(item.created),
        context:
          tokens(item.context_length) ??
          tokens(nested(item, "top_provider", "context_length")) ??
          tokens(item.context_window) ??
          tokens(item.max_context_length) ??
          tokens(item.max_model_len) ??
          tokens(spec.availableContextTokens) ??
          tokens(nested(item, "model_info", "max_input_tokens")) ??
          tokens(item.max_input_tokens),
        output:
          tokens(nested(item, "top_provider", "max_completion_tokens")) ??
          tokens(item.max_completion_tokens) ??
          tokens(item.max_output_tokens) ??
          tokens(item.max_tokens) ??
          tokens(spec.maxCompletionTokens) ??
          tokens(nested(item, "model_info", "max_output_tokens")),
        cost: price(item),
        images: input
          ? input.includes("image")
          : tags
            ? tags.includes("vision")
            : (flag(capabilities.vision) ?? flag(specCapabilities.supportsVision)),
        draws: output?.includes("image") || undefined,
        tools: parameters
          ? parameters.includes("tools")
          : tags
            ? tags.includes("tool-use")
            : (flag(capabilities.function_calling) ?? flag(specCapabilities.supportsFunctionCalling)),
        reasoning: efforts?.length
          ? true
          : parameters
            ? parameters.includes("reasoning") || parameters.includes("reasoning_effort")
            : tags
              ? tags.includes("reasoning")
              : (flag(capabilities.reasoning) ?? flag(specCapabilities.supportsReasoning)),
        efforts: efforts?.length ? efforts : undefined,
      }),
    ]
  })
}

/** Anthropic's `/v1/models`: names and dates; newer answers add sizes, picture input and effort levels. */
export function anthropic(body: unknown): Listed[] {
  const data = record(body) && Array.isArray(body.data) ? body.data : []
  return data.flatMap((item): Listed[] => {
    if (!record(item) || !text(item.id)) return []
    const capabilities = record(item.capabilities) ? item.capabilities : {}
    const effort = record(capabilities.effort) ? capabilities.effort : undefined
    const efforts = effort
      ? Object.entries(effort).flatMap(([level, value]) => (nested(value, "supported") === true ? [level] : []))
      : undefined
    const window = tokens(item.max_input_tokens)
    return [
      said({
        id: text(item.id)!,
        name: text(item.display_name),
        released: time(item.created_at),
        context: window,
        input: window,
        output: tokens(item.max_tokens),
        images: flag(nested(capabilities, "image_input", "supported")),
        efforts: efforts?.length ? efforts : undefined,
        reasoning: efforts?.length ? true : undefined,
      }),
    ]
  })
}

/** Gemini's `models.list`: what generates content, with its sizes and whether it thinks. */
export function google(body: unknown): Listed[] {
  const data = record(body) && Array.isArray(body.models) ? body.models : []
  return data.flatMap((item): Listed[] => {
    if (!record(item) || !text(item.name)) return []
    if (!strings(item.supportedGenerationMethods)?.includes("generateContent")) return []
    const window = tokens(item.inputTokenLimit)
    return [
      said({
        id: text(item.name)!.replace(/^models\//, ""),
        name: text(item.displayName),
        context: window,
        input: window,
        output: tokens(item.outputTokenLimit),
        reasoning: flag(item.thinking),
      }),
    ]
  })
}

/** Cohere's `/v1/models`: models by name; chat ones by their endpoints, features say tools and pictures. */
export function cohere(body: unknown): Listed[] {
  const data = record(body) && Array.isArray(body.models) ? body.models : []
  return data.flatMap((item): Listed[] => {
    if (!record(item) || !text(item.name) || !strings(item.endpoints)?.includes("chat")) return []
    const features = strings(item.features)
    return [
      said({
        id: text(item.name)!,
        context: tokens(item.context_length),
        tools: features ? features.includes("tools") || features.includes("strict_tools") : undefined,
        images: features ? features.includes("vision") : undefined,
      }),
    ]
  })
}

/**
 * The model a listed entry makes for a provider. Unsaid values: the window is assumed at
 * ASSUMED_CONTEXT and marked so; no price is none (a subscription, or a provider that keeps it to
 * itself); thinking levels are the default set unless the provider says the model does not think.
 */
export function model(provider: Provider.Info, item: Listed): Model.Info {
  const id = Model.ID.make(item.id)
  const base: Model.Info = {
    ...Model.Info.default(provider.id, id),
    name: item.name ?? item.id,
    ...(provider.package === "@opencode/ai/providers/openai-compatible" ? { settings: { provider: provider.id } } : {}),
    capabilities: {
      tools: item.tools ?? true,
      input: item.images === false ? ["text"] : ["text", "image"],
      output: item.draws ? ["text", "image"] : ["text"],
    },
    time: { released: item.released ?? 0 },
    cost: item.cost
      ? [
          {
            input: Money.USDPerMillionTokens.make(item.cost.input),
            output: Money.USDPerMillionTokens.make(item.cost.output),
            cache: {
              read: Money.USDPerMillionTokens.make(item.cost.cacheRead ?? 0),
              write: Money.USDPerMillionTokens.make(item.cost.cacheWrite ?? 0),
            },
          },
        ]
      : [],
    limit: item.context
      ? {
          context: item.context,
          ...(item.input ? { input: item.input } : {}),
          output: item.output ?? Math.min(DEFAULT_OUTPUT, item.context),
        }
      : { context: ASSUMED_CONTEXT, output: item.output ?? DEFAULT_OUTPUT, assumed: true },
  }
  const variants =
    item.reasoning === false
      ? []
      : Variant.resolve({ ...base, package: provider.package }, [{ type: "effort", values: item.efforts }])
  return { ...base, variants: [...variants] }
}

/** A request for a provider's list and how to read the answer. */
export type Ask = {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly read: (body: unknown) => Listed[]
}

type Reader = {
  readonly path: string
  readonly headers: (key: string) => Record<string, string>
  readonly read: (body: unknown) => Listed[]
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` })
const OPENAI: Reader = { path: "/models", headers: bearer, read: openai }

/** The list each SDK package's API keeps, by the package a provider definition names. */
const READERS: Readonly<Record<string, Reader>> = {
  "@ai-sdk/anthropic": {
    path: "/models?limit=1000",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
    read: anthropic,
  },
  "@ai-sdk/google": { path: "/models?pageSize=1000", headers: (key) => ({ "x-goog-api-key": key }), read: google },
  "@ai-sdk/cohere": { path: "/models?endpoint=chat&page_size=1000", headers: bearer, read: cohere },
  "@ai-sdk/openai-compatible": OPENAI,
  "@ai-sdk/openai": OPENAI,
  "@openrouter/ai-sdk-provider": OPENAI,
  "@ai-sdk/gateway": OPENAI,
  "@ai-sdk/groq": OPENAI,
  "@ai-sdk/mistral": OPENAI,
  "@ai-sdk/xai": OPENAI,
  "@ai-sdk/togetherai": OPENAI,
  "@ai-sdk/deepinfra": OPENAI,
  "@ai-sdk/cerebras": OPENAI,
  "@ai-sdk/perplexity": OPENAI,
  "venice-ai-sdk-provider": OPENAI,
  "@aihubmix/ai-sdk-provider": OPENAI,
}

/** Where the API lives for providers whose definition names no address: the SDK package knows it. */
const ADDRESSES: Readonly<Record<string, string>> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
  cohere: "https://api.cohere.com/v1",
  xai: "https://api.x.ai/v1",
  groq: "https://api.groq.com/openai/v1",
  mistral: "https://api.mistral.ai/v1",
  togetherai: "https://api.together.xyz/v1",
  deepinfra: "https://api.deepinfra.com/v1/openai",
  cerebras: "https://api.cerebras.ai/v1",
  perplexity: "https://api.perplexity.ai/v1",
  venice: "https://api.venice.ai/api/v1",
  aihubmix: "https://aihubmix.com/v1",
  vercel: "https://ai-gateway.vercel.sh/v1",
}

/**
 * How to ask a provider for its list with a key: the address set in the configuration, else the
 * definition's, else where its API lives. A provider whose list this product cannot read (Bedrock,
 * Vertex, Azure deployments, …) or whose address misses a variable gives nothing to ask.
 */
export function ask(
  definition: ProviderDefinitions.Definition,
  settings: Provider.Settings | undefined,
  key: string,
): Ask | undefined {
  const reader = READERS[definition.npm]
  const configured = typeof settings?.baseURL === "string" ? settings.baseURL : undefined
  const address = expand(configured ?? definition.api ?? ADDRESSES[definition.id])
  if (!reader || !address) return undefined
  const base = address.replace(/\/+$/, "")
  // OpenAI's own list holds every model of the account — images, speech, embeddings — and says nothing of which chat.
  const read = base === ADDRESSES.openai ? (body: unknown) => reader.read(body).filter(openaiChat) : reader.read
  return { url: `${base}${reader.path}`, headers: reader.headers(key), read }
}

/** OpenAI's chat models by name: `gpt-`, `o` with a digit, `chatgpt-`, less the ones that draw, speak, hear or search. */
function openaiChat(item: Listed) {
  if (!/^(gpt-|o\d|chatgpt-)/.test(item.id)) return false
  return !/(image|audio|realtime|tts|transcri|embedding|moderation|search|instruct|deep-research)/.test(item.id)
}

/** `${NAME}` in an address from the environment; undefined while any is missing. */
function expand(address: string | undefined) {
  if (!address) return undefined
  const filled = address.replace(/\$\{([^}]+)\}/g, (placeholder, name: string) => process.env[name] ?? placeholder)
  return filled.includes("${") ? undefined : filled
}

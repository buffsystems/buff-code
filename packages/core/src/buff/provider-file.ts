export * as BuffProviderFile from "./provider-file.js"

import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import { BuffProvider } from "@opencode/schema/buff-provider"
import { BuffLocale } from "./locale.js"

/**
 * Свои OpenAI-совместимые провайдеры в файле конфигурации (#562): текст на входе, текст на
 * выходе. Правится только запись провайдера — комментарии, другие настройки и то, что человек
 * дописал в запись руками (заголовки, лимиты моделей), остаются. Ключа в файле нет.
 */
const FORMAT = { formattingOptions: { tabSize: 2, insertSpaces: true } }
const BROKEN = "The configuration file cannot be read: it has a markup error. Fix it by hand."

type Raw = Record<string, unknown>
const record = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value)

function document(text: string): Raw {
  if (!text.trim()) return {}
  const errors: ParseError[] = []
  const parsed: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !record(parsed)) throw new Error(BuffLocale.t(BROKEN))
  return parsed
}

/** Что модель читает и пишет, по `capabilities` в файле (#27): картинки на входе и на выходе. */
function flags(config: Raw): Pick<BuffProvider.Model, "images" | "draws"> {
  const caps = record(config.capabilities) ? config.capabilities : undefined
  if (!caps) return {}
  const has = (list: unknown) => Array.isArray(list) && list.includes("image")
  return { images: has(caps.input), draws: has(caps.output) }
}

/** What a server's model list says a model reads and writes (#27): OpenRouter's
 *  `architecture.input_modalities`/`output_modalities` (or the same at the top level), LiteLLM's
 *  `supports_vision`. null — the list says nothing, the person decides. */
export function listedModalities(item: unknown): BuffProvider.Modalities | null {
  if (!record(item)) return null
  const arch = record(item.architecture) ? item.architecture : item
  const input = arch.input_modalities
  const output = arch.output_modalities
  if (Array.isArray(input) || Array.isArray(output))
    return {
      images: Array.isArray(input) && input.includes("image"),
      draws: Array.isArray(output) && output.includes("image"),
    }
  const info = record(item.model_info) ? item.model_info : item
  if (typeof info.supports_vision === "boolean") return { images: info.supports_vision, draws: false }
  return null
}

const tokens = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined

/** Окно модели по `limit` в файле (#898): контекст и потолок ответа, если они там названы. */
function sizes(config: Raw): Pick<BuffProvider.Model, "context" | "output"> {
  const limit = record(config.limit) ? config.limit : {}
  const context = tokens(limit.context)
  const output = tokens(limit.output)
  return { ...(context ? { context } : {}), ...(output ? { output } : {}) }
}

/**
 * What a server's model list says about a model's size (#898): OpenRouter's `context_length` and
 * `top_provider.max_completion_tokens`, vLLM's `max_model_len`, Groq's `context_window`, LiteLLM's
 * `model_info.max_input_tokens` / `max_output_tokens`. null — the list says nothing.
 */
export function listedWindow(item: unknown): BuffProvider.Window | null {
  if (!record(item)) return null
  const info = record(item.model_info) ? item.model_info : {}
  const top = record(item.top_provider) ? item.top_provider : {}
  const context =
    tokens(item.context_length) ??
    tokens(top.context_length) ??
    tokens(item.max_model_len) ??
    tokens(item.context_window) ??
    tokens(info.max_input_tokens) ??
    tokens(item.max_input_tokens)
  const output =
    tokens(top.max_completion_tokens) ??
    tokens(item.max_completion_tokens) ??
    tokens(info.max_output_tokens) ??
    tokens(item.max_output_tokens)
  if (!context && !output) return null
  return { ...(context ? { context } : {}), ...(output ? { output } : {}) }
}

/**
 * LiteLLM's `/model/info` → windows by the model's public name (#898): its `/models` names no
 * sizes, this route does — when the proxy's owner wrote them in. Anything else reads as nothing.
 */
export function infoWindows(reply: unknown): Record<string, BuffProvider.Window> {
  const data = record(reply) && Array.isArray(reply.data) ? reply.data : []
  return Object.fromEntries(
    data.flatMap((item: unknown) => {
      if (!record(item) || typeof item.model_name !== "string" || !item.model_name) return []
      const said = listedWindow(item)
      return said ? [[item.model_name, said]] : []
    }),
  )
}

/** Свои провайдеры файла: записи `providers` с адресом сервера. */
export function providers(text: string): Omit<BuffProvider.Entry, "hasKey">[] {
  const section = document(text).providers
  if (!record(section)) return []
  return Object.entries(section).flatMap(([id, raw]) => {
    if (!record(raw) || !record(raw.settings) || typeof raw.settings.baseURL !== "string") return []
    const models = record(raw.models) ? raw.models : {}
    return [
      {
        id,
        name: typeof raw.name === "string" ? raw.name : id,
        baseURL: raw.settings.baseURL,
        models: Object.entries(models).map(([model, config]) =>
          record(config)
            ? {
                id: model,
                ...(typeof config.name === "string" ? { name: config.name } : {}),
                ...flags(config),
                ...sizes(config),
              }
            : { id: model },
        ),
      },
    ]
  })
}

/** Записать провайдера (`undefined` — убрать). Прежние настройки записи и её моделей сохраняются. */
export function withProvider(
  text: string,
  id: string,
  draft: Omit<BuffProvider.Draft, "id" | "key"> | undefined,
): string {
  const section = document(text).providers
  const before = record(section) && record(section[id]) ? section[id] : undefined
  const base = text.trim() ? text : "{}\n"
  if (!draft && !before) return text
  const next = draft && {
    ...before,
    name: draft.name.trim(),
    package: BuffProvider.PACKAGE,
    settings: {
      ...(record(before?.settings) ? before.settings : {}),
      baseURL: draft.baseURL.trim().replace(/\/+$/, ""),
    },
    models: Object.fromEntries(
      draft.models
        .filter((model) => model.id.trim())
        .map((model) => {
          const kept = (record(before?.models) && record(before.models[model.id]) ? before.models[model.id] : {}) as Raw
          const name = model.name?.trim()
          // Что модель читает и пишет (#27), когда это сказано: картинка уйдёт только видящей.
          const capabilities =
            model.images === undefined && model.draws === undefined
              ? {}
              : {
                  capabilities: {
                    tools: true,
                    input: ["text", ...(model.images ? ["image"] : [])],
                    output: ["text", ...(model.draws ? ["image"] : [])],
                  },
                }
          // Окно модели (#898): названное — в `limit`; 0 — человек снял его в форме, и модель снова
          // честно «без окна»; не сказано — остаётся то, что в файле (в том числе вписанное руками).
          const written = (record(kept.limit) ? kept.limit : {}) as Raw
          const { context: _context, ...rest } = written
          const context = tokens(model.context)
          const output = tokens(model.output)
          const limit = {
            ...(model.context === undefined ? written : rest),
            ...(context ? { context } : {}),
            ...(output ? { output } : {}),
          }
          const { limit: _limit, ...others } = kept
          // Свой сервер не обязан знать `store` (LiteLLM перед Anthropic отказывает на нём);
          // совместимость, заданную руками, не трогаем.
          return [
            model.id.trim(),
            {
              compatibility: { supportsStore: false },
              ...others,
              ...(name ? { name } : {}),
              ...capabilities,
              ...(Object.keys(limit).length ? { limit } : {}),
            },
          ]
        }),
    ),
  }
  const edited = applyEdits(base, modify(base, ["providers", id], next, FORMAT))
  return edited.endsWith("\n") ? edited : `${edited}\n`
}

const at = (text: string, keys: readonly string[]) =>
  keys.reduce<unknown>((node, key) => (record(node) ? node[key] : undefined), document(text))

/** Takes out the sections along `keys` that are left empty, deepest first. */
function dropEmpty(text: string, keys: readonly string[]): string {
  return [...Array(keys.length).keys()].reverse().reduce((current, depth) => {
    const path = keys.slice(0, depth + 1)
    const value = at(current, path)
    if (!record(value) || Object.keys(value).length > 0) return current
    return applyEdits(current, modify(current, path, undefined, FORMAT))
  }, text)
}

const ending = (text: string) => (text.endsWith("\n") ? text : `${text}\n`)

/**
 * Name the window of any provider's model (#1143) — for a model whose provider sends none — as the
 * config's `providers.<id>.models.<id>.limit.context`; 0 takes it out, and an entry left empty goes
 * too. Everything else in the file stays.
 */
export function withWindow(text: string, providerID: string, modelID: string, context: number): string {
  const path = ["providers", providerID, "models", modelID, "limit"]
  const named = tokens(context)
  if (!named && at(text, [...path, "context"]) === undefined) return text
  const base = text.trim() ? text : "{}\n"
  const edited = applyEdits(base, modify(base, [...path, "context"], named, FORMAT))
  return ending(named ? edited : dropEmpty(edited, path))
}

/**
 * A model typed by hand for a provider that gives no list (#1143): an entry under the provider's
 * models, which the config makes a model with the assumed window. Taken out, it goes with whatever
 * the file said of it, and the sections it leaves empty go too.
 */
export function withModel(text: string, providerID: string, modelID: string, present: boolean): string {
  const path = ["providers", providerID, "models", modelID]
  const there = at(text, path) !== undefined
  if (present === there) return text
  const base = text.trim() ? text : "{}\n"
  const edited = applyEdits(base, modify(base, path, present ? {} : undefined, FORMAT))
  return ending(present ? edited : dropEmpty(edited, path.slice(0, -1)))
}

export * as SessionRunnerModel from "./model.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import { LanguageModel } from "@opencode/ai"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Context, Effect, Layer, Schema } from "effect"
import type { Entry as ConfigEntry } from "@opencode/schema/config"
import { Config } from "../../config.js"
import { ModelResolver } from "../../model-resolver.js"
import { Variant } from "../../variant.js"
import { SessionSchema } from "../schema.js"

export class ModelNotSelectedError extends Schema.TaggedError<ModelNotSelectedError>()(
  "SessionRunnerModel.ModelNotSelectedError",
  { sessionID: SessionSchema.ID },
) {
  override get message() {
    return `No model is available for session ${this.sessionID}`
  }
}

export class ModelUnavailableError extends Schema.TaggedError<ModelUnavailableError>()(
  "SessionRunnerModel.ModelUnavailableError",
  { providerID: Provider.ID, modelID: Model.ID },
) {
  override get message() {
    if (this.providerID === "azure-cognitive-services")
      return `Model unavailable: ${this.providerID}/${this.modelID}. This provider has been deprecated; use azure/${this.modelID} instead.`
    if (this.providerID === "google-vertex-anthropic")
      return `Model unavailable: ${this.providerID}/${this.modelID}. This provider has been deprecated; use google-vertex/${this.modelID} instead.`
    return `Model unavailable: ${this.providerID}/${this.modelID}`
  }
}
export const VariantUnavailableError = ModelResolver.VariantUnavailableError
export type VariantUnavailableError = ModelResolver.VariantUnavailableError
export const UnsupportedPackageError = ModelResolver.UnsupportedPackageError
export type UnsupportedPackageError = ModelResolver.UnsupportedPackageError
export const ModelConfigurationError = ModelResolver.ModelConfigurationError
export type ModelConfigurationError = ModelResolver.ModelConfigurationError
export const ModelInitializationError = ModelResolver.ModelInitializationError
export type ModelInitializationError = ModelResolver.ModelInitializationError
export const UnresolvedProviderVariablesError = ModelResolver.UnresolvedProviderVariablesError
export type UnresolvedProviderVariablesError = ModelResolver.UnresolvedProviderVariablesError
export const UnsupportedCompactionError = ModelResolver.UnsupportedCompactionError
export type UnsupportedCompactionError = ModelResolver.UnsupportedCompactionError

export type Error = ModelNotSelectedError | ModelUnavailableError | ModelResolver.Error
export type Resolved = ModelResolver.Resolved

export interface Interface {
  /** Availability is sampled lazily for each explicitly selected model resolution. */
  readonly resolve: (
    session: SessionSchema.Info,
    available: () => Effect.Effect<ReadonlyArray<Model.Info>>,
    /** Buff (#1301): the level this one request is made at, whatever the session's own (or its subagent's) is. */
    level?: "low" | "none",
  ) => Effect.Effect<Resolved, Error>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRunnerModel") {}

/** Builds a Resolved whose catalog identity mirrors the route model. Test or embedding seam. */
export const resolved = (
  model: LanguageModel,
  options: {
    readonly capabilities: Model.Capabilities
    readonly variant?: Model.VariantID
    readonly cost: Model.Info["cost"]
    readonly limit: Model.Info["limit"]
    readonly compaction?: Provider.Compaction
    readonly transport?: Provider.Transport
  },
): Resolved => ({
  model,
  ref: Model.Ref.make({
    id: Model.ID.make(model.id),
    providerID: Provider.ID.make(model.provider),
    ...(options.variant === undefined ? {} : { variant: options.variant }),
  }),
  capabilities: options.capabilities,
  cost: options.cost,
  limit: options.limit,
  compaction: options.compaction,
  transport: options.transport,
})

/** The variant a session runs at (#900): its own, else the config's default thinking level — the one key every client and
 *  the platform's engine share; `withVariant` lowers it to what the model offers. A subagent runs at the config's level
 *  for subagents when there is one (#1301): it inherits the chat's level, and on a high one helpers thought in circles. */
export function sessionVariant(
  variant: Model.VariantID | undefined,
  entries: readonly ConfigEntry[],
  subagent = false,
): Model.VariantID | undefined {
  const helper = subagent ? Config.latest(entries, "subagent_thinking") : undefined
  if (helper) return Model.VariantID.make(helper)
  if (variant !== undefined && variant !== "default") return variant
  const thinking = Config.latest(entries, "thinking")
  return thinking ? Model.VariantID.make(thinking) : undefined
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const resolver = yield* ModelResolver.Service
    const config = yield* Config.Service
    return Service.of({
      resolve: Effect.fn("SessionRunnerModel.resolve")(function* (session, available, level) {
        const forced = level === undefined ? undefined : Model.VariantID.make(level)
        const offered = (info: Model.Info) => (level === "none" ? Variant.withOff(info) : info)
        // Location plugins populate and filter the catalog asynchronously during layer startup.
        if (!session.model) {
          const resolved = yield* resolver.resolve()
          if (!resolved) return yield* new ModelNotSelectedError({ sessionID: session.id })
          // The config's default model takes the config's thinking level too (#900): `buff run` without --model
          // (the platform's engine) went out with no level at all.
          const variant = forced ?? sessionVariant(undefined, yield* config.entries(), session.parentID !== undefined)
          if (variant === undefined) return resolved
          const info = (yield* available()).find(
            (model) => model.providerID === resolved.ref.providerID && model.id === resolved.ref.id,
          )
          return info ? yield* resolver.resolveModel(offered(info), variant) : resolved
        }
        const selected = (yield* available()).find(
          (model) => model.providerID === session.model?.providerID && model.id === session.model.id,
        )
        if (!selected)
          return yield* new ModelUnavailableError({
            providerID: session.model.providerID,
            modelID: session.model.id,
          })
        return yield* resolver.resolveModel(
          offered(selected),
          forced ?? sessionVariant(session.model.variant, yield* config.entries(), session.parentID !== undefined),
        )
      }),
    })
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [ModelResolver.node, Config.node] })

export * as ProviderDefinitions from "./provider-definitions.js"

import { AISDKNative } from "./aisdk-native.js"
import { Provider } from "./provider.js"
import { LIST } from "./provider-definitions/list.js"

/**
 * How to reach a provider (autonomous-dev/cloud-front#1143): the SDK package it speaks, its base
 * URL and the variables that may carry its key. Never its models: those come from the provider's
 * own answer (ModelList). Refreshed by script/update-provider-definitions.ts.
 */
export type Definition = {
  readonly id: string
  readonly name: string
  readonly npm: string
  readonly api?: string
  readonly env: readonly string[]
}

export const all: readonly Definition[] = LIST

/** The package a provider is reached through: Core's native one where it has it, else the AI SDK package. */
export function packageOf(definition: Definition) {
  return AISDKNative.native(definition.npm, { providerID: definition.id }) ?? Provider.aisdk(definition.npm)
}

export function info(definition: Definition): Provider.Info {
  const packageName = packageOf(definition)
  return {
    id: Provider.ID.make(definition.id),
    name: definition.name,
    activation: "auto",
    package: packageName,
    // Workers AI builds its own account URL; the definition's address is a template it does not take.
    ...(definition.api && packageName !== "@opencode/ai/providers/cloudflare-workers-ai"
      ? { settings: { baseURL: definition.api } }
      : {}),
  }
}

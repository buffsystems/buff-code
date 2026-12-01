import { Image } from "@opencode/core/image"
import { Effect, Layer } from "effect"

/** Passthrough resizer for tests that build Tool.node without a Location. */
export const imagePassthrough = Layer.mock(Image.Service, {
  normalize: (_resource, content) => Effect.succeed(content),
  requestBudget: Effect.succeed(Image.DEFAULT_MAX_REQUEST_BASE64_BYTES),
})

import { TextAttachment } from "@opencode/core/text-attachment"
import { Effect, Layer } from "effect"

/** The engine's own inline limit (#1075), for tests that build the model request without a Location. */
export const textAttachmentDefault = Layer.mock(TextAttachment.Service, {
  inlineMaxBytes: Effect.succeed(TextAttachment.DEFAULT_INLINE_MAX_BYTES),
})

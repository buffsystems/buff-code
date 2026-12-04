export * as ConfigTextAttachmentPlugin from "./text-attachment.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { Config } from "../../config.js"
import { TextAttachment } from "../../text-attachment.js"
import { ConfigEntryObserver } from "./entry-observer.js"

/** `media.text.inline_max_bytes` (#1075): до какого размера текстовое вложение уходит модели целиком. */
export const Plugin = define({
  id: "opencode.config.text-attachment",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const attachments = yield* TextAttachment.Service
    const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, attachments.reload())
    yield* attachments.transform((editor) => {
      for (const entry of loaded.entries) {
        if (entry.type !== "document") continue
        const limit = entry.info.media?.text?.inline_max_bytes
        if (limit !== undefined) editor.configure({ inlineMaxBytes: limit })
      }
    })
  }),
})

import { describe, expect, test } from "bun:test"
import { Message } from "@opencode/ai"
import { ConfigTextAttachmentPlugin } from "@opencode/core/config/plugin/text-attachment"
import { Config } from "@opencode/core/config"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { unsupportedParts } from "@opencode/core/session/model-request"
import { SessionMediaFiles } from "@opencode/core/session/media-files"
import { TextAttachment } from "@opencode/core/text-attachment"
import { Document, Info, type Entry } from "@opencode/schema/config"
import { Effect, Layer, Schema } from "effect"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"

// #1075: a text file attached from the phone, the web or the window is saved where the agent reads it;
// a small one reaches the model whole, a large one as its path and beginning, to be read in full.
const capabilities = { tools: true, input: ["text"], output: ["text"] }
const lines = (count: number) => Array.from({ length: count }, (_, i) => `Строка ${i + 1}: реплика участника встречи`)
const part = (text: string, filename = "встреча.txt") => ({
  type: "media" as const,
  mediaType: "text/plain",
  data: Buffer.from(text).toString("base64"),
  filename,
})
const savedAt = (media: ReturnType<typeof part>, where: string) =>
  new Map([[SessionMediaFiles.mediaKey(media.data), where]])
const shown = (media: ReturnType<typeof part>, options: Parameters<typeof unsupportedParts>[2]) =>
  unsupportedParts([Message.user([Message.text("Сделай саммари"), media])], capabilities, options)[0]?.content

describe("a text attachment (#1075)", () => {
  test("under the limit reaches the model whole, with the path it is saved at", () => {
    const media = part("короткая заметка")
    expect(shown(media, { saved: savedAt(media, "/tmp/a/0123-встреча.txt") })).toEqual([
      Message.text("Сделай саммари"),
      Message.text(
        '\n\nAttached file: "встреча.txt", saved at /tmp/a/0123-встреча.txt (its whole content is below)\n\nкороткая заметка',
      ),
    ])
  })

  test("over the limit reaches the model as its path, size and beginning, with the order to read it all", () => {
    const text = lines(2_000).join("\n")
    const media = part(text)
    const [, note] = shown(media, { saved: savedAt(media, "/tmp/a/0123-встреча.txt") }) ?? []
    const body = note?.type === "text" ? note.text : ""
    expect(Buffer.byteLength(text)).toBeGreaterThan(TextAttachment.DEFAULT_INLINE_MAX_BYTES)
    expect(body).toStartWith('\n\nAttached file: "встреча.txt": a text file of 2000 lines')
    expect(body).toContain("saved at /tmp/a/0123-встреча.txt")
    expect(body).toContain("read all of it from that path")
    expect(body).toContain("Строка 40: ")
    expect(body).not.toContain("Строка 41: ")
    expect(body).toEndWith("[… the rest is in the file: 2000 lines in all]")
  })

  test("the limit is the one given", () => {
    const media = part(lines(50).join("\n"))
    const [, note] = shown(media, { saved: savedAt(media, "/tmp/a/x.txt"), textInlineMaxBytes: 100 }) ?? []
    expect(note?.type === "text" && note.text).toContain("Only its beginning is below")
  })

  test("a long first line does not bring the whole file in as its beginning", () => {
    const media = part("а".repeat(200_000))
    const [, note] = shown(media, { saved: savedAt(media, "/tmp/a/x.txt") }) ?? []
    const body = note?.type === "text" ? note.text : ""
    expect(body.length).toBeLessThan(6_000)
    expect(body).toEndWith("[… the rest is in the file: 1 line in all]")
  })

  test("that could not be saved reaches the model whole, as before, whatever its size", () => {
    const text = lines(2_000).join("\n")
    const [, note] = shown(part(text), {}) ?? []
    expect(note).toEqual(
      Message.text(
        `\n\nAttached file: "встреча.txt" (its whole content is below; there is no copy of it on disk)\n\n${text}`,
      ),
    )
  })

  test("is among the files saved for the agent, under its own name", async () => {
    const media = part("текст")
    expect(SessionMediaFiles.replaced([Message.user(media)], capabilities, new Map())).toEqual([
      { key: SessionMediaFiles.mediaKey(media.data), data: media.data, mime: "text/plain", name: "встреча.txt" },
    ])
  })
})

const it = testEffect(Layer.merge(PluginTestLayer, AppNodeBuilder.build(TextAttachment.node)))
const decode = Schema.decodeUnknownSync(Info)
const document = (text: NonNullable<typeof Info.Encoded.media>["text"]): Entry =>
  new Document({ type: "document", info: decode({ media: { text } }) })

describe("ConfigTextAttachmentPlugin (#1075)", () => {
  it.live("sets the inline limit of a text attachment from config", () =>
    Effect.gen(function* () {
      const attachments = yield* TextAttachment.Service
      const plugins = yield* Plugin.Service
      expect(yield* attachments.inlineMaxBytes).toBe(50 * 1024)
      yield* ConfigTextAttachmentPlugin.Plugin.effect(yield* PluginHost.make(plugins))
      expect(yield* attachments.inlineMaxBytes).toBe(8_192)
    }).pipe(Effect.provide(Config.testLayer([document({ inline_max_bytes: 8_192 })]))),
  )
})

import { describe, expect } from "bun:test"
import { readFile } from "node:fs/promises"
import { OpenAIChat } from "@opencode/ai/protocols"
import { Agent } from "@opencode/schema/agent"
import { Money } from "@opencode/schema/money"
import type { FileAttachment } from "@opencode/schema/prompt"
import { Session } from "@opencode/schema/session"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Image } from "@opencode/core/image"
import { Location } from "@opencode/core/location"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { toLLMMessages } from "@opencode/core/session/runner/to-llm-message"
import { DateTime, Effect, Layer } from "effect"
import { tempGlobalLayer } from "./fixture/global"
import { testEffect } from "./lib/effect"
import { textAttachmentDefault } from "./lib/text-attachment"
import { PluginTestLayer } from "./plugin/fixture"

const it = testEffect(Layer.merge(PluginTestLayer, AppNodeBuilder.build(Image.node)))

const session = Session.Info.make({
  id: Session.ID.make("ses_attachments"),
  projectID: Project.ID.global,
  cost: Money.USD.zero,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
  location: Location.Ref.make({ directory: AbsolutePath.make("/project") }),
})
const model = SessionRunnerModel.resolved(OpenAIChat.route.model({ id: "m", provider: "test" }), {
  capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] },
  cost: [],
  limit: { context: 200_000, output: 32_000 },
})
const transport = SessionModelTransport.Service.of({
  bind: () => ({ execute: () => Effect.die("unused WebSocket execution") }),
  close: () => Effect.void,
  closeAll: Effect.void,
})

const file = (name: string, mime: string, content: string) =>
  ({ name, mime, data: Buffer.from(content).toString("base64"), source: { type: "inline" } }) as FileAttachment

const savedAt = (text: string) => /saved at (\S+?)[:.]?(?:\s|$)/.exec(text)?.[1] ?? ""

// Claude Code gets its messages apart from the request, so it asks the request how a file is shown.
describe("the attachments of a message as the request shows them (#1308)", () => {
  it.live("a video and a long text come with the path of the saved file; a picture comes as content", () =>
    Effect.gen(function* () {
      const long = "line of the log\n".repeat(5_000)
      const files = [
        file("clip.mp4", "application/octet-stream", "video bytes"),
        file("app.log", "text/plain", long),
        file("a.png", "image/png", "png"),
      ]
      const requests = yield* SessionModelRequest.Service.pipe(
        Effect.provide(
          SessionModelRequest.layer.pipe(Layer.provide(Layer.merge(tempGlobalLayer, textAttachmentDefault))),
        ),
      )
      const message = { id: "msg_1", type: "user", text: "look", files, time: { created: DateTime.makeUnsafe(0) } }
      const prepared = yield* requests.primary({
        session,
        agent: Agent.ID.make("build"),
        model,
        system: [],
        messages: toLLMMessages([message as never], model.ref, "test"),
      })
      const [video, log, picture] = prepared.attachments(files)
      if (video?.type !== "text" || log?.type !== "text") throw new Error("expected text")
      expect(video.text).toContain('"clip.mp4"')
      expect(yield* Effect.promise(() => readFile(savedAt(video.text), "utf8"))).toBe("video bytes")
      expect(log.text.length).toBeLessThan(long.length / 2)
      expect(yield* Effect.promise(() => readFile(savedAt(log.text), "utf8"))).toBe(long)
      expect(picture).toMatchObject({ type: "media", mediaType: "image/png" })
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )
})

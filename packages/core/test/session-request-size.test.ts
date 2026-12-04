// #1034: pictures read during a turn accumulate in the history; the request that carries them
// all must stay under the provider's body limit.
import { describe, expect } from "bun:test"
import { Message, ToolResultPart } from "@opencode/ai"
import { OpenAIChat } from "@opencode/ai/protocols"
import { compileRequest } from "@opencode/ai/route/client"
import { Agent } from "@opencode/schema/agent"
import { Money } from "@opencode/schema/money"
import { Session } from "@opencode/schema/session"
import { Image } from "@opencode/core/image"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { DateTime, Effect, Layer } from "effect"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"
import { tempGlobalLayer } from "./fixture/global"
import { textAttachmentDefault } from "./lib/text-attachment"

const it = testEffect(Layer.merge(PluginTestLayer, AppNodeBuilder.build(Image.node)))

/** The body limit of the gateway behind the cloud chat: «Request body too large (limit 7864320 bytes)». */
const GATEWAY_BODY_LIMIT = 7_864_320
/** Each picture is well inside the per-picture limit (5 MiB of base64). */
const PICTURE = "a".repeat(2_300_000)

const session = Session.Info.make({
  id: Session.ID.make("ses_request_size"),
  projectID: Project.ID.global,
  cost: Money.USD.zero,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
  location: Location.Ref.make({ directory: AbsolutePath.make("/project") }),
})
const model = SessionRunnerModel.resolved(OpenAIChat.route.model({ id: "fast", provider: "test" }), {
  capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
  cost: [],
  limit: { context: 200_000, output: 32_000 },
})
const transport = SessionModelTransport.Service.of({
  bind: () => ({ execute: () => Effect.die("unused WebSocket execution") }),
  close: () => Effect.void,
  closeAll: Effect.void,
})

const read = (id: string, name: string) => [
  Message.assistant([{ type: "tool-call", id, name: "read", input: { path: name } }]),
  Message.tool(
    ToolResultPart.make({
      id,
      name: "read",
      result: {
        type: "content",
        value: [
          { type: "text", text: "Image read successfully" },
          { type: "file", uri: `data:image/png;base64,${PICTURE}`, mime: "image/png", name },
        ],
      },
    }),
  ),
]

/** The reported turn: a picture from the person, then three more the agent made and read. */
const history = [
  Message.user([
    Message.text("Перерисуй картинку в svg"),
    { type: "media", mediaType: "image/png", data: PICTURE, filename: "source.png" },
  ]),
  ...read("call_1", "preview.png"),
  ...read("call_2", "preview_big.png"),
  ...read("call_3", "crop_face.png"),
]

const bodyBytes = Effect.fnUntraced(function* (budget?: number) {
  if (budget !== undefined) {
    const image = yield* Image.Service
    yield* image.transform((editor) => editor.configure({ maxRequestBase64Bytes: budget }))
  }
  const requests = yield* SessionModelRequest.Service.pipe(
    Effect.provide(SessionModelRequest.layer.pipe(Layer.provide(Layer.merge(tempGlobalLayer, textAttachmentDefault)))),
  )
  const prepared = yield* requests.primary({
    session,
    agent: Agent.ID.make("build"),
    model,
    system: [],
    messages: history,
  })
  const compiled = yield* compileRequest(prepared.request)
  return { bytes: Buffer.byteLength(JSON.stringify(compiled.body)), body: JSON.stringify(compiled.body) }
})

describe("request size with pictures in the history (#1034)", () => {
  it.effect("four pictures, each within the per-picture limit, exceed the gateway limit when nothing bounds their sum", () =>
    Effect.gen(function* () {
      const unbounded = yield* bodyBytes(64 * 1024 * 1024)
      expect(unbounded.bytes).toBeGreaterThan(GATEWAY_BODY_LIMIT)
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )

  it.effect("by default the request stays under the gateway limit: the oldest pictures give way to a note", () =>
    Effect.gen(function* () {
      const bounded = yield* bodyBytes()
      expect(bounded.bytes).toBeLessThan(GATEWAY_BODY_LIMIT)
      expect(bounded.body).toContain("Перерисуй картинку в svg")
      expect(bounded.body).toContain('The image \\"source.png\\" was removed to fit the request size')
      expect(bounded.body).toContain('The image \\"preview.png\\" was removed to fit the request size')
      expect(bounded.body).not.toContain('The image \\"crop_face.png\\"')
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )
})

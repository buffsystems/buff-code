// Вопрос перед продолжением длинного чата после паузы (#1145): задаётся обычной формой вопроса,
// только когда чат длинный и последний ответ был давно.
import { describe, expect } from "bun:test"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import type { Entry } from "@opencode/schema/config"
import { Clock, DateTime, Deferred, Effect, Fiber, Layer } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Bus } from "@opencode/core/bus"
import { Form } from "@opencode/core/form"
import { BuffSecret } from "@opencode/core/buff/secret"
import { BuffLongChatGate } from "@opencode/core/buff/long-chat-gate"
import { patchConfigText } from "@opencode/core/config"
import type { SessionMessage } from "@opencode/core/session/message"
import { SessionSchema } from "@opencode/core/session/schema"
import { fakeKV } from "./fake-kv"
import { testEffect } from "../lib/effect"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Bus.node, Form.node]), [
    BuffSecret.node.replace(Layer.succeed(BuffSecret.Service, BuffSecret.make(fakeKV()))),
  ]),
)
const sessionID = SessionSchema.ID.make("ses_long_chat")
const MINUTE = 60_000

/** The last answer of the chat: its context size and how long ago it ended. */
const answer = (tokens: number, ago: number) =>
  Effect.map(
    Clock.currentTimeMillis,
    (now) =>
      ({
        type: "assistant",
        time: { created: DateTime.makeUnsafe(now - ago), completed: DateTime.makeUnsafe(now - ago) },
        tokens: { input: 1000, output: 500, reasoning: 0, cache: { read: tokens - 1500, write: 0 } },
      }) as unknown as SessionMessage.Info,
  )

/** The whole check the runner makes: due, then asked. */
const ask = (messages: SessionMessage.Info[], entries: Entry[] = []) =>
  Effect.gen(function* () {
    const forms = yield* Form.Service
    if (!(yield* BuffLongChatGate.due({ entries, messages }))) return false
    return yield* BuffLongChatGate.ask(forms, sessionID)
  })

/** Asks, answers the question the way a client would, and returns what was decided and asked. */
const answering = (messages: SessionMessage.Info[], value: string) =>
  Effect.gen(function* () {
    const forms = yield* Form.Service
    const bus = yield* Bus.Service
    const created = yield* Deferred.make<Form.Info>()
    const unsubscribe = yield* bus.listen((event) =>
      event.type === Form.Event.Created.type
        ? Deferred.succeed(created, (event.data as { readonly form: Form.Info }).form).pipe(Effect.asVoid)
        : Effect.void,
    )
    yield* Effect.addFinalizer(() => unsubscribe)
    const fiber = yield* ask(messages).pipe(Effect.forkScoped)
    const form = yield* Deferred.await(created)
    yield* forms.reply({ id: form.id, answer: { [BuffLongChat.FIELD]: value } })
    return { shorten: yield* Fiber.join(fiber), form }
  })

describe("the question before continuing a long chat after a pause", () => {
  it.effect("is asked in a long chat after half an hour, as a question every client shows", () =>
    Effect.gen(function* () {
      const result = yield* answering([yield* answer(150_000, 31 * MINUTE)], BuffLongChat.COMPRESS)
      expect(result.shorten).toBe(true)
      expect(result.form.sessionID).toBe(sessionID)
      expect(result.form.metadata).toEqual({ kind: "question", buffLongChat: true })
      const field = result.form.fields[0]
      expect(field?.type === "string" ? field.options?.map((option) => option.value) : undefined).toEqual([
        BuffLongChat.COMPRESS,
        BuffLongChat.CONTINUE,
      ])
    }),
  )

  it.effect("continuing as is leaves the history alone", () =>
    Effect.gen(function* () {
      expect((yield* answering([yield* answer(150_000, 31 * MINUTE)], BuffLongChat.CONTINUE)).shorten).toBe(false)
    }),
  )

  it.effect("is not asked in a short chat, after a short pause, in a new chat or with the warnings off", () =>
    Effect.gen(function* () {
      expect(yield* ask([yield* answer(90_000, 60 * MINUTE)])).toBe(false)
      expect(yield* ask([yield* answer(150_000, 10 * MINUTE)])).toBe(false)
      expect(yield* ask([])).toBe(false)
      const off = { type: "document", info: { experimental: { long_chat_warnings: false } } } as unknown as Entry
      expect(yield* ask([yield* answer(150_000, 60 * MINUTE)], [off])).toBe(false)
      const forms = yield* Form.Service
      expect(yield* forms.list()).toEqual([])
    }),
  )

  it.effect("follows the thresholds set in Buff Code", () =>
    Effect.gen(function* () {
      const lower = { type: "document", info: { experimental: { long_chat_tokens: 50_000, long_chat_idle_minutes: 5 } } }
      const forms = yield* Form.Service
      const fiber = yield* ask([yield* answer(60_000, 6 * MINUTE)], [lower as unknown as Entry]).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      const [pending] = yield* Effect.eventually(
        forms.list().pipe(Effect.filterOrFail((list) => list.length > 0)),
      )
      yield* forms.cancel(pending!.id)
      // A question closed without an answer continues as is: the person's message is not lost.
      expect(yield* Fiber.join(fiber)).toBe(false)
    }),
  )
})

describe("the long-chat settings in the config file", () => {
  it.effect("are written into the experimental section and removed by null", () =>
    Effect.sync(() => {
      const on = patchConfigText("{}\n", { experimental: { long_chat_tokens: 80_000, long_chat_warnings: false } })
      expect(JSON.parse(on).experimental).toEqual({ long_chat_tokens: 80_000, long_chat_warnings: false })
      expect(JSON.parse(patchConfigText(on, { experimental: { long_chat_tokens: null } })).experimental).toEqual({
        long_chat_warnings: false,
      })
    }),
  )
})

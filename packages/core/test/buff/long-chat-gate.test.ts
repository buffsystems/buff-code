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
import type { Patch } from "@opencode/schema/config"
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

/** Where answers are remembered: the key-value store for a chat, the config for every chat. */
const memory = () => {
  const patches: Patch[] = []
  return { kv: fakeKV(), patches, config: { update: (patch: Patch) => Effect.sync(() => void patches.push(patch)) } }
}

/** The whole check the runner makes: due, then asked. */
const ask = (messages: SessionMessage.Info[], entries: Entry[] = [], kept = memory()) =>
  Effect.gen(function* () {
    const forms = yield* Form.Service
    if (!(yield* BuffLongChatGate.due({ entries, messages }))) return false
    return yield* BuffLongChatGate.ask({ forms, kv: kept.kv, config: kept.config, sessionID })
  })

/** Asks, answers the question the way a client would, and returns what was decided and asked. */
const answering = (
  messages: SessionMessage.Info[],
  value: string,
  extra: Record<string, string> = {},
  kept = memory(),
) =>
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
    const fiber = yield* ask(messages, [], kept).pipe(Effect.forkScoped)
    const form = yield* Deferred.await(created)
    yield* forms.reply({ id: form.id, answer: { [BuffLongChat.FIELD]: value, ...extra } })
    return { shorten: yield* Fiber.join(fiber), form }
  })

describe("the question before continuing a long chat after a pause", () => {
  it.effect("is asked in a long chat after half an hour, as a question every client shows", () =>
    Effect.gen(function* () {
      const result = yield* answering([yield* answer(150_000, 31 * MINUTE)], BuffLongChat.COMPRESS)
      expect(result.shorten).toBe(true)
      expect(result.form.sessionID).toBe(sessionID)
      expect(result.form.metadata).toEqual({ kind: "question", buffLongChat: true, buffLongChatRemember: true })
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

describe("«don't ask again» (#1157)", () => {
  const entry = (experimental: object) => ({ type: "document", info: { experimental } }) as unknown as Entry

  it.effect("in this chat keeps the answer for this chat only", () =>
    Effect.gen(function* () {
      const kept = memory()
      const long = yield* answer(150_000, 31 * MINUTE)
      expect((yield* answering([long], BuffLongChat.COMPRESS, { remember: "chat" }, kept)).shorten).toBe(true)
      expect(yield* BuffLongChatGate.remembered({ entries: [], kv: kept.kv, sessionID })).toBe(BuffLongChat.COMPRESS)
      const other = SessionSchema.ID.make("ses_other")
      expect(yield* BuffLongChatGate.remembered({ entries: [], kv: kept.kv, sessionID: other })).toBeUndefined()
      expect(kept.patches).toEqual([])
    }),
  )

  it.effect("for every chat writes the answer into the settings", () =>
    Effect.gen(function* () {
      const kept = memory()
      const long = yield* answer(150_000, 31 * MINUTE)
      expect((yield* answering([long], BuffLongChat.CONTINUE, { remember: "always" }, kept)).shorten).toBe(false)
      expect(kept.patches).toEqual([{ experimental: { long_chat_pause: BuffLongChat.CONTINUE } }])
      expect(kept.kv.data.size).toBe(0)
    }),
  )

  it.effect("the settings' answer wins over the chat's; «ask» falls back to the chat's", () =>
    Effect.gen(function* () {
      const kv = fakeKV()
      yield* kv.set(BuffLongChatGate.key(sessionID), BuffLongChat.CONTINUE)
      const always = [entry({ long_chat_pause: "compress" })]
      expect(yield* BuffLongChatGate.remembered({ entries: always, kv, sessionID })).toBe(BuffLongChat.COMPRESS)
      const asking = [entry({ long_chat_pause: "ask" })]
      expect(yield* BuffLongChatGate.remembered({ entries: asking, kv, sessionID })).toBe(BuffLongChat.CONTINUE)
    }),
  )

  it.effect("an answer without it, or a dismissed question, keeps nothing", () =>
    Effect.gen(function* () {
      const kept = memory()
      yield* answering([yield* answer(150_000, 31 * MINUTE)], BuffLongChat.COMPRESS, {}, kept)
      expect(kept.kv.data.size).toBe(0)
      expect(kept.patches).toEqual([])
    }),
  )

  it.effect("is accepted only on the long-chat question and only as chat or always", () =>
    Effect.gen(function* () {
      const forms = yield* Form.Service
      const field = { key: "q0", type: "string" as const, options: [{ value: "a", label: "A" }] }
      const plain = yield* forms.create({ sessionID, title: "Q", fields: [field] })
      const foreign = yield* forms.reply({ id: plain.id, answer: { q0: "a", remember: "chat" } }).pipe(Effect.flip)
      expect(foreign._tag).toBe("Form.InvalidAnswerError")
      const long = yield* forms.create({
        sessionID,
        title: "Long chat",
        metadata: { kind: "question", buffLongChat: true },
        fields: BuffLongChat.fields(),
      })
      const wrong = yield* forms
        .reply({ id: long.id, answer: { q0: BuffLongChat.COMPRESS, remember: "forever" } })
        .pipe(Effect.flip)
      expect(wrong._tag).toBe("Form.InvalidAnswerError")
      yield* forms.reply({ id: long.id, answer: { q0: BuffLongChat.COMPRESS, remember: "always" } })
      expect(yield* forms.state(long.id)).toEqual({
        status: "answered",
        answer: { q0: BuffLongChat.COMPRESS, remember: "always" },
      })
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
      const pause = patchConfigText("{}\n", { experimental: { long_chat_pause: "compress" } })
      expect(JSON.parse(pause).experimental).toEqual({ long_chat_pause: "compress" })
      expect(JSON.parse(patchConfigText(pause, { experimental: { long_chat_pause: null } })).experimental ?? {}).toEqual({})
    }),
  )
})

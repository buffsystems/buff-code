// The chat a background pass works for, as the engine sees it (#1147).
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { BuffBackgroundModel } from "../../src/buff/background-model"
import { BuffMemoryPassChat } from "../../src/buff/memory-pass-chat"

const ref = (providerID: string, id: string) => ({ providerID: Provider.ID.make(providerID), id: Model.ID.make(id) })
const source = { model: () => ref("sub", "small"), usedPct: async () => 10 }
const remove = BuffBackgroundModel.register("sub", source)

const sessions = (model: ReturnType<typeof ref> | undefined) =>
  ({
    get: () => Effect.succeed({ model }),
    context: () => Effect.succeed([]),
  }) as unknown as BuffMemoryPassChat.Sessions

test("a chat with no model of its own runs on the default one: the default model's subscription is the chat's", async () => {
  const chat = BuffMemoryPassChat.make(sessions(undefined), () => Effect.succeed(ref("sub", "default")))
  expect(await Effect.runPromise(chat.subscription("ses_1"))).toBe(source)
  const own = BuffMemoryPassChat.make(sessions(ref("other", "m")), () => Effect.succeed(ref("sub", "default")))
  expect(await Effect.runPromise(own.subscription("ses_1"))).toBeUndefined()
  const none = BuffMemoryPassChat.make(sessions(undefined))
  expect(await Effect.runPromise(none.subscription("ses_1"))).toBeUndefined()
  remove()
})

test("the passes launched for a chat are counted per chat: the interval runs from a pass that reached the model", async () => {
  const created: string[] = []
  const engine = {
    get: () => Effect.succeed({ model: ref("sub", "default") }),
    create: () => Effect.sync(() => ({ id: `ses_pass${created.push("x")}` })),
    prompt: () => Effect.void,
    context: () => Effect.succeed([]),
  } as unknown as BuffMemoryPassChat.Sessions
  const chat = BuffMemoryPassChat.make(engine)
  expect(chat.launches("ses_a")).toBe(0)
  await Effect.runPromise(chat.launch({ parent: "ses_a", role: "gate", prompt: "p" } as never))
  await Effect.runPromise(chat.launch({ parent: "ses_a", role: "extraction", prompt: "p" } as never))
  expect(chat.launches("ses_a")).toBe(2)
  expect(chat.launches("ses_b")).toBe(0)
})

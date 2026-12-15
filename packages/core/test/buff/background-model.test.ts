// Фоновая работа на подписке Buff (#1147): кто её называет и откуда берётся расход.
import { expect, test } from "bun:test"
import { BuffBackgroundModel } from "../../src/buff/background-model"

test("a provider names its background source; the last live one answers, a removed one is gone", () => {
  const a = { model: () => undefined, usedPct: async () => 10 }
  const b = { model: () => undefined, usedPct: async () => 20 }
  const offA = BuffBackgroundModel.register("p1147", a)
  const offB = BuffBackgroundModel.register("p1147", b)
  expect(BuffBackgroundModel.get("p1147")).toBe(b)
  offB()
  expect(BuffBackgroundModel.get("p1147")).toBe(a)
  offA()
  expect(BuffBackgroundModel.get("p1147")).toBeUndefined()
  expect(BuffBackgroundModel.get("own-key")).toBeUndefined()
})

test("the usage of a subscription is its fullest window; no windows — not known", () => {
  expect(BuffBackgroundModel.highest([{ usedPct: 30 }, { usedPct: 81 }])).toBe(81)
  expect(BuffBackgroundModel.highest([])).toBeUndefined()
})

test("a cloud machine names its subscription by environment: the background tier and where its usage is", async () => {
  const asked: string[] = []
  const reply = { windows: [{ id: "5h", used_pct: 42, reset_at: null }, { id: "week", used_pct: 12 }] }
  const cloud = BuffBackgroundModel.fromEnv(
    { BUFF_BACKGROUND_MODEL: "gw/fast", BUFF_USAGE_URL: "http://broker/usage" },
    async (url) => {
      asked.push(String(url))
      return Response.json(reply)
    },
  )
  expect(cloud?.providerID).toBe("gw")
  expect(JSON.stringify(cloud?.source.model())).toBe('{"providerID":"gw","id":"fast"}')
  expect(await cloud?.source.usedPct()).toBe(42)
  expect(asked).toEqual(["http://broker/usage"])
  // Расход не получен — не известен.
  const down = BuffBackgroundModel.fromEnv(
    { BUFF_BACKGROUND_MODEL: "gw/fast", BUFF_USAGE_URL: "http://broker/usage" },
    async () => new Response("no", { status: 502 }),
  )
  expect(await down?.source.usedPct()).toBeUndefined()
  // Без обеих переменных машина подписку не называет.
  expect(BuffBackgroundModel.fromEnv({ BUFF_BACKGROUND_MODEL: "gw/fast" })).toBeUndefined()
  expect(BuffBackgroundModel.fromEnv({ BUFF_USAGE_URL: "http://broker/usage" })).toBeUndefined()
})

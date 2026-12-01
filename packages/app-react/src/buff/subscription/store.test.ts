import { expect, test } from "bun:test"
import { BuffSubscription } from "@opencode/schema/buff-subscription"
import { dayLabel, refreshSubscription, subscription, usageState } from "./store"

const usage = (windows: unknown[], status = "active", carry_pct?: number, warn_pct?: number) =>
  BuffSubscription.usage(
    {
      subscription: { status, plan_name: "Базовый", plan_name_en: "Basic" },
      windows,
      carry_pct,
      hints: { warn_pct, poll_seconds: 60 },
    },
    "ivan",
  )

// The operator's threshold is the same on the site, the phone and here; without one — 90 %.
test("the chip's tone follows the server's warning threshold", () => {
  const at = (used_pct: number, warn?: number) =>
    usageState(usage([{ id: "week", used_pct, reset_at: null }], "active", 0, warn))
  expect(at(85, 80)).toBe("low")
  expect(at(79, 80)).toBe("ok")
  expect(at(92, 95)).toBe("ok")
  expect(at(89)).toBe("ok")
  expect(at(90)).toBe("low")
  expect(at(100, 95)).toBe("exhausted")
})

test("a signed-out answer clears the numbers, a failure keeps them with the reason", async () => {
  const known = usage([{ id: "5h", used_pct: 12, reset_at: null }])
  await refreshSubscription("k", async () => known)
  expect(subscription.get().get("k")?.usage).toEqual(known)
  await refreshSubscription("k", () => Promise.reject(new Error("offline")))
  expect(subscription.get().get("k")?.usage).toEqual(known)
  expect(subscription.get().get("k")?.problem).toBeTruthy()
  await refreshSubscription("k", () => Promise.reject({ type: "signed_out" }))
  expect(subscription.get().get("k")).toEqual({})
})

// #1014: by how much the carried-over remainder enlarged the limits travels with the usage.
test("the carry-over is kept with the numbers, through a failure too", async () => {
  await refreshSubscription("c", async () => usage([{ id: "week", used_pct: 40, reset_at: null }], "active", 40))
  expect(subscription.get().get("c")?.usage?.carryPct).toBe(40)
  await refreshSubscription("c", () => Promise.reject(new Error("offline")))
  expect(subscription.get().get("c")?.usage?.carryPct).toBe(40)
  await refreshSubscription("c", async () => usage([{ id: "week", used_pct: 41, reset_at: null }]))
  expect(subscription.get().get("c")?.usage?.carryPct).toBe(0)
})

// The share is of the enlarged limit: the tone follows it alone, whatever the carry-over.
test("with enlarged limits the chip's tone still follows the share", () => {
  expect(usageState(usage([{ id: "week", used_pct: 60, reset_at: null }], "active", 40))).toBe("ok")
  expect(usageState(usage([{ id: "week", used_pct: 99.9, reset_at: null }], "active", 40))).toBe("low")
  expect(usageState(usage([{ id: "week", used_pct: 100, reset_at: null }], "active", 40))).toBe("exhausted")
})

test("the chip's tone follows the busiest window and the subscription's state", () => {
  expect(usageState(usage([{ id: "5h", used_pct: 12, reset_at: null }]))).toBe("ok")
  expect(
    usageState(
      usage([
        { id: "5h", used_pct: 12, reset_at: null },
        { id: "week", used_pct: 93, reset_at: null },
      ]),
    ),
  ).toBe("low")
  expect(usageState(usage([{ id: "5h", used_pct: 100, reset_at: null }]))).toBe("exhausted")
  expect(usageState(usage([], "grace"))).toBe("exhausted")
})

test("the day the subscription lasts until reads in the window's language", () => {
  expect(dayLabel("2026-12-24T22:59:59+00:00", "ru-RU")).toBe("24.12.2026")
  expect(dayLabel("2026-12-24T22:59:59+00:00", "en-US")).toBe("12/24/2026")
  expect(dayLabel("soon", "ru-RU")).toBeUndefined()
})

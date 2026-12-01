// Расход подписки аккаунта Buff в окне (#966): тон чипа и дата на языке окна.
import { expect, test } from "bun:test"
import { BuffSubscription } from "@opencode/schema/buff-subscription"
import { dayLabel, usageState } from "./subscription"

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

// Порог предупреждения задаёт оператор — один на сайт, телефон и компьютер; без него — 90 %.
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

// #1014: лимиты увеличены переносом остатка — доля уже от увеличенного лимита, тон идёт за ней.
test("with enlarged limits the chip's tone still follows the share", () => {
  expect(usageState(usage([{ id: "week", used_pct: 60, reset_at: null }], "active", 40))).toBe("ok")
  expect(usageState(usage([{ id: "week", used_pct: 99.9, reset_at: null }], "active", 40))).toBe("low")
  expect(usageState(usage([{ id: "week", used_pct: 100, reset_at: null }], "active", 40))).toBe("exhausted")
})

test("the day the subscription lasts until reads in the window's language", () => {
  expect(dayLabel("2026-12-24T22:59:59+00:00", "ru")).toBe("24.12.2026")
  expect(dayLabel("2026-12-24T22:59:59+00:00", "en")).toBe("12/24/2026")
  expect(dayLabel("soon", "ru")).toBeUndefined()
})

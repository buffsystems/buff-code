// The subscription summary (#966, #1014): the plan, each window, and — when the unspent remainder
// of past weeks is carried over — one line saying by how much the limits grew.
import { afterEach, expect, test } from "bun:test"
import { BuffSubscription } from "@opencode/schema/buff-subscription"
import { I18nProvider, preloadLanguage } from "../../i18n/provider"
import { render, settle } from "../../test/render"
import { SubscriptionSummary } from "./subscription"

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

const storage = (locale: string) => ({
  getItem: () => JSON.stringify({ locale }),
  setItem: () => undefined,
  removeItem: () => undefined,
})

const usage = (carry?: unknown, windows?: unknown[], hints?: unknown) =>
  BuffSubscription.usage(
    {
      hints,
      ok: true,
      subscription: { status: "active", plan_name: "Базовый", plan_name_en: "Basic" },
      windows: windows ?? [
        { id: "5h", used_pct: 12, reset_at: null },
        { id: "week", used_pct: 100, reset_at: null },
      ],
      ...(carry === undefined ? {} : { carry_pct: carry }),
    },
    "ivan",
  )

async function mount(value: BuffSubscription.Usage, locale: "ru" | "en") {
  const view = render(
    <I18nProvider storage={storage(locale)} initial={await preloadLanguage(storage(locale))}>
      <SubscriptionSummary usage={value} />
    </I18nProvider>,
  )
  cleanup.push(view.unmount)
  await settle()
  const carry = view.element.querySelector('[data-slot="carry"]')
  const window = (id: string) => view.element.querySelector<HTMLElement>(`[data-window="${id}"]`)
  return { element: view.element, carry, window }
}

test("carried-over limits: one line under the windows, in the window's language", async () => {
  expect((await mount(usage(40), "ru")).carry?.textContent).toBe(
    "Лимит увеличен на 40 % — перенесён неизрасходованный остаток прошлых недель.",
  )
  expect((await mount(usage(40), "en")).carry?.textContent).toBe(
    "Limit raised by 40% — the unspent remainder of past weeks is carried over.",
  )
})

test("plain plan limits, an older server or no windows: no such line", async () => {
  expect((await mount(usage(0), "ru")).carry).toBeNull()
  expect((await mount(usage(), "ru")).carry).toBeNull()
  expect((await mount(usage(40, []), "ru")).carry).toBeNull()
})

test("with enlarged limits the share is of the enlarged limit: 100 % reads as used up, less does not", async () => {
  const view = await mount(usage(40), "ru")
  expect(view.window("week")?.textContent).toContain("израсходовано 100 %")
  expect(view.window("week")?.querySelector('[role="progressbar"]')?.getAttribute("data-state")).toBe("exhausted")
  expect(view.window("week")?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("100")
  expect(view.window("5h")?.textContent).toContain("израсходовано 12 %")
  expect(view.window("5h")?.querySelector('[role="progressbar"]')?.getAttribute("data-state")).toBe("ok")
})

test("a window's bar turns «low» from the server's warning threshold, 90 % without one", async () => {
  const windows = [
    { id: "5h", used_pct: 85, reset_at: null },
    { id: "week", used_pct: 92, reset_at: null },
  ]
  const state = async (hints?: unknown) => {
    const view = await mount(usage(0, windows, hints), "ru")
    return ["5h", "week"].map((id) => view.window(id)?.querySelector('[role="progressbar"]')?.getAttribute("data-state"))
  }
  expect(await state({ warn_pct: 80, poll_seconds: 60 })).toEqual(["low", "low"])
  expect(await state({ warn_pct: 95, poll_seconds: 60 })).toEqual(["ok", "ok"])
  expect(await state()).toEqual(["ok", "low"])
  expect(await state({ warn_pct: 0 })).toEqual(["ok", "low"])
})

/** @jsxImportSource @opentui/solid */
// Расход подписки аккаунта Buff в консоли (#966): подпись в строке состояния и что показывает /usage.
import { afterEach, expect, test } from "bun:test"
import { onMount } from "solid-js"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { InputRenderable, RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import type { Context } from "@opencode/plugin/tui/context"
import { BuffSubscription } from "@opencode/schema/buff-subscription"
import { adoptLocale, t } from "../../src/feature-plugins/buff/locale-state"
import { rowWidth, type Row, UsageLabel, usageRows } from "../../src/feature-plugins/buff/subscription"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

afterEach(() => adoptLocale("ru"))

const color = RGBA.fromInts(200, 200, 200)
const context = {
  theme: { text: { base: color, muted: color, feedback: { warning: { base: color }, error: { base: color } } } },
} as unknown as Context

const now = Date.parse("2026-11-24T10:00:00Z")
const usage = (windows: unknown[], subscription: Record<string, unknown> = {}, carry_pct?: unknown, hints?: unknown) =>
  BuffSubscription.usage(
    {
      carry_pct,
      hints,
      ok: true,
      subscription: {
        status: "active",
        plan_name: "Базовый",
        plan_name_en: "Basic",
        active_until: "2026-12-24T22:59:59+00:00",
        ...subscription,
      },
      windows,
    },
    "ivan",
  )
const calm = usage([
  { id: "5h", used_pct: 12, reset_at: "2026-11-24T12:30:00Z" },
  { id: "week", used_pct: 5, reset_at: "2026-11-30T00:00:00Z" },
])

async function frame(value: BuffSubscription.Usage | undefined) {
  const app = await testRender(() => <UsageLabel context={context} usage={value} />, { width: 80, height: 1 })
  try {
    await app.renderOnce()
    return app.captureCharFrame()
  } finally {
    app.renderer.destroy()
  }
}

test("the status line shows the busiest window, short; nothing while it is unknown", async () => {
  expect(await frame(calm)).toContain("5 ч · 12 %")
  expect(
    await frame(
      usage([
        { id: "5h", used_pct: 3, reset_at: null },
        { id: "week", used_pct: 97, reset_at: null },
      ]),
    ),
  ).toContain("неделя · 97 %")
  expect(await frame(usage([], { status: "grace" }))).toContain("закончилась")
  expect((await frame(undefined)).trim()).toBe("")
})

/** The rows as the list shows them: «title description», a line without a title on its own. */
const shown = (rows: readonly Row[]) => rows.map((row) => [row.title, row.description].filter(Boolean).join(" "))

test("/usage: the account, the plan by its name, and each window with its share and reset time", () => {
  expect(usageRows(calm, now)).toEqual([
    { title: "Аккаунт Buff", description: "ivan", value: 0 },
    { title: "Тариф", description: "Базовый · действует до 24.12.2026", value: 1 },
    { title: "Лимит на 5 часов", description: "12 % · обновится через 2 ч 30 мин", value: 2 },
    { title: "Лимит на неделю", description: "5 % · обновится через 5 д 14 ч", value: 3 },
  ])
})

test("/usage without an active subscription says what happened to it", () => {
  const rows = usageRows(usage([], { status: "none", plan_name: null, plan_name_en: null, active_until: null }), now)
  expect(shown(rows)).toEqual(["Аккаунт Buff ivan", "Тариф подписки нет"])
  // What does not fit the row goes below it whole — the list would cut it.
  expect(shown(usageRows(usage([], { status: "blocked" }), now)).slice(1)).toEqual([
    "Тариф Базовый",
    "доступ остановлен — напишите в поддержку",
  ])
  expect(shown(usageRows(usage([], { status: "grace" }), now)).slice(1)).toEqual([
    "Тариф Базовый",
    "закончилась — идёт срок чтения, модели выключены",
  ])
})

test("a window not started yet has no reset time", () => {
  expect(usageRows(usage([{ id: "5h", used_pct: 0, reset_at: null }]), now)[2]).toEqual({
    title: "Лимит на 5 часов",
    description: "0 %",
    value: 2,
  })
})

// #1014: the unspent remainder of past weeks is carried over — both windows are larger than the
// plan's. The share is already of the enlarged limit; /usage adds one line saying by how much.
const WINDOWS = [
  { id: "5h", used_pct: 12, reset_at: "2026-11-24T12:30:00Z" },
  { id: "week", used_pct: 100, reset_at: "2026-11-30T00:00:00Z" },
]
const CARRY_RU = "Лимит увеличен на 40 % — перенесён неизрасходованный остаток прошлых недель."
const CARRY_EN = "Limit raised by 40% — the unspent remainder of past weeks is carried over."
const carried = usage(WINDOWS, {}, 40)

test("/usage with carried-over limits: one line under the windows, in the person's language", () => {
  expect(shown(usageRows(carried, now))).toEqual([
    "Аккаунт Buff ivan",
    "Тариф Базовый · действует до 24.12.2026",
    "Лимит на 5 часов 12 % · обновится через 2 ч 30 мин",
    "Лимит на неделю 100 % · обновится через 5 д 14 ч",
    "Лимит увеличен на 40 % — перенесён",
    "неизрасходованный остаток прошлых недель.",
  ])
  adoptLocale("en")
  expect(shown(usageRows(carried, now)).slice(2)).toEqual([
    "5-hour limit 12% · resets in 2 h 30 min",
    "Weekly limit 100% · resets in 5 d 14 h",
    "Limit raised by 40% — the unspent remainder of past",
    "weeks is carried over.",
  ])
})

test("/usage with plain plan limits, an older server or no windows: no such line", () => {
  for (const carry of [0, undefined, "40", -3]) expect(usageRows(usage(WINDOWS, {}, carry), now)).toHaveLength(4)
  expect(usageRows(usage([], {}, 40), now)).toHaveLength(2)
})

// The list cuts a row longer than itself. In a narrow console a row keeps what fits and the rest —
// the reset time first of all — goes below it, so nothing is lost down to 40 columns.
test("/usage in a narrow console: the share and the reset time are whole, on a line of their own", () => {
  expect(shown(usageRows(carried, now, rowWidth(50)))).toEqual([
    "Аккаунт Buff ivan",
    "Тариф Базовый · действует до 24.12.2026",
    "Лимит на 5 часов 12 %",
    "обновится через 2 ч 30 мин",
    "Лимит на неделю 100 %",
    "обновится через 5 д 14 ч",
    "Лимит увеличен на 40 % — перенесён",
    "неизрасходованный остаток прошлых",
    "недель.",
  ])
  for (const locale of ["ru", "en"] as const) {
    adoptLocale(locale)
    for (const columns of [80, 62, 50, 40]) {
      const rows = usageRows(carried, now, rowWidth(columns))
      // A line without a title is drawn one column in.
      expect(rows.every((row) => shown([row])[0]!.length + (row.title ? 0 : 1) <= rowWidth(columns))).toBe(true)
      expect(rows.map((row) => row.value)).toEqual(rows.map((_, index) => index))
    }
  }
})

test("the status line with enlarged limits: the share alone, 100 % is the used-up window", async () => {
  expect(await frame(usage(WINDOWS, {}, 40))).toContain("неделя · 100 %")
  expect(await frame(usage([{ id: "week", used_pct: 60, reset_at: null }], {}, 40))).toContain("неделя · 60 %")
})

/** /usage as the console draws it: the real select dialog over the rows; `down` moves the choice. */
async function dialogFrames(value: BuffSubscription.Usage, width: number, height = 40, down = 0) {
  await using root = await tmpdir()
  const state = path.join(root.path, "state")
  await mkdir(state, { recursive: true })
  const config = createTuiResolvedConfig()
  const [
    { ConfigProvider },
    { ThemeProvider },
    { Keymap },
    { DialogProvider, useDialog },
    { DialogSelect },
    { ToastProvider },
  ] = await Promise.all([
    import("../../src/config"),
    import("../../src/context/theme"),
    import("../../src/context/keymap"),
    import("../../src/ui/dialog"),
    import("../../src/ui/dialog-select"),
    import("../../src/ui/toast"),
  ])
  const title = t("Subscription usage")
  function Shown() {
    const dialog = useDialog()
    onMount(() =>
      dialog.replace(() => <DialogSelect title={title} options={[...usageRows(value, now, rowWidth(width))]} />),
    )
    return null
  }
  const app = await testRender(
    () => (
      <TestTuiContexts directory={root.path} paths={{ home: root.path, state, worktree: root.path }}>
        <ConfigProvider config={config}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <ToastProvider>
                <DialogProvider>
                  <Shown />
                </DialogProvider>
              </ToastProvider>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width, height, kittyKeyboard: true },
  )
  try {
    app.renderer.start()
    await app.waitForFrame((text) => text.includes(title))
    await app.waitFor(() => app.renderer.currentFocusedEditor instanceof InputRenderable)
    const frames = [app.captureCharFrame()]
    for (let step = 0; step < down; step++) {
      app.mockInput.pressArrow("down")
      await app.renderOnce()
      frames.push(app.captureCharFrame())
    }
    return frames
  } finally {
    app.renderer.destroy()
  }
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).join(" ")
/** Every row is on the screen, whole and in order. */
const drawn = (frame: string, rows: readonly Row[]) => words(frame).includes(shown(rows).join(" "))

test("/usage drawn at 80, 50 and 40 columns, ru and en: every row is whole — nothing is cut", async () => {
  for (const locale of ["ru", "en"] as const) {
    adoptLocale(locale)
    for (const columns of [80, 50, 40]) {
      const [frame] = await dialogFrames(carried, columns)
      expect(drawn(frame!, usageRows(carried, now, rowWidth(columns)))).toBe(true)
      const said = words(frame!)
      expect(said).toContain(locale === "ru" ? "12 %" : "12%")
      expect(said).toContain(locale === "ru" ? "обновится через 2 ч 30 мин" : "resets in 2 h 30 min")
      expect(said).toContain(locale === "ru" ? "обновится через 5 д 14 ч" : "resets in 5 d 14 h")
      expect(said).toContain(locale === "ru" ? "прошлых недель." : "carried over.")
    }
  }
  adoptLocale("ru")
  expect(words((await dialogFrames(usage(WINDOWS, {}, 0), 80))[0]!)).not.toContain("Лимит увеличен")
})

// A console lower than 24 rows shows only a part of the list. Every line is a row of its own, so
// the choice walks down to the last one and the list scrolls with it.
test("/usage in a short console: the arrow keys reach every line down to the carry-over's last one", async () => {
  for (const [columns, height] of [
    [80, 20],
    [80, 16],
    [40, 16],
    // 13 rows or fewer left the list no height: its rows were drawn over one another.
    [80, 13],
    [40, 8],
  ] as const) {
    const rows = usageRows(carried, now, rowWidth(columns))
    const frames = (await dialogFrames(carried, columns, height, rows.length - 1)).map(words)
    expect(frames[0]).not.toContain(shown(rows).at(-1)!)
    for (const line of shown(rows)) expect(frames.some((frame) => frame.includes(line))).toBe(true)
    expect(frames.at(-1)).toContain(shown(rows).at(-1)!)
  }
})

test("the status line turns to the warning colour from the server's threshold, 90 % without one", async () => {
  const muted = RGBA.fromInts(10, 10, 10)
  const warning = RGBA.fromInts(20, 20, 20)
  const error = RGBA.fromInts(30, 30, 30)
  const themed = {
    theme: { text: { base: muted, muted, feedback: { warning: { base: warning }, error: { base: error } } } },
  } as unknown as Context
  const shade = async (used_pct: number, hints?: unknown) => {
    const value = usage([{ id: "week", used_pct, reset_at: null }], {}, 0, hints)
    const app = await testRender(() => <UsageLabel context={themed} usage={value} />, { width: 80, height: 1 })
    try {
      await app.renderOnce()
      return app.captureSpans().lines[0]!.spans[0]!.fg.toInts()[0]
    } finally {
      app.renderer.destroy()
    }
  }
  expect(await shade(85, { warn_pct: 80, poll_seconds: 60 })).toBe(20)
  expect(await shade(79, { warn_pct: 80, poll_seconds: 60 })).toBe(10)
  expect(await shade(92, { warn_pct: 95, poll_seconds: 60 })).toBe(10)
  expect(await shade(89)).toBe(10)
  expect(await shade(90)).toBe(20)
  expect(await shade(92, { warn_pct: 500 })).toBe(20)
  expect(await shade(100, { warn_pct: 95, poll_seconds: 60 })).toBe(30)
})

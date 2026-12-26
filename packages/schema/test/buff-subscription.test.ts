// Подписка личного аккаунта Buff (#966): уровни моделей, тариф и окна расхода — как прочитать и сказать.
import { describe, expect, test } from "bun:test"
import { BuffI18n } from "../src/buff-i18n.js"
import { BuffSubscription } from "../src/buff-subscription.js"

const ru: BuffI18n.T = (text, params) => BuffI18n.t("ru", text, params)

const reply = {
  ok: true,
  tiers: [
    {
      id: "fast",
      name: "Сбалансированная",
      name_en: "Balanced",
      context: 200000,
      max_output: 16384,
      input: ["text"],
      output: ["text"],
      tools: true,
    },
    {
      id: "optimal",
      name: "Продвинутая",
      name_en: "Advanced",
      context: null,
      max_output: null,
      input: ["text", "image"],
      output: ["text"],
      tools: true,
      levels: ["low", "medium", "high"],
    },
    { name: "без идентификатора" },
  ],
  default: "optimal",
  small: "fast",
  subscription: {
    status: "active",
    plan: "plus",
    active_until: "2026-12-01T00:00:00Z",
    plan_name: "Средний",
    plan_name_en: "Plus",
  },
}

describe("уровни моделей подписки", () => {
  test("ответ сервера → уровни: окно и потолок вывода — если сервер их знает", () => {
    const models = BuffSubscription.models(reply)
    expect(models.tiers).toEqual([
      {
        id: "fast",
        name: "Сбалансированная",
        nameEn: "Balanced",
        context: 200000,
        output: 16384,
        input: ["text"],
        outputs: ["text"],
        tools: true,
        levels: [],
      },
      {
        id: "optimal",
        name: "Продвинутая",
        nameEn: "Advanced",
        input: ["text", "image"],
        outputs: ["text"],
        tools: true,
        levels: ["low", "medium", "high"],
      },
    ])
    expect(models.default).toBe("optimal")
    expect(models.small).toBe("fast")
    expect(models.plan).toEqual({
      status: "active",
      name: "Средний",
      nameEn: "Plus",
      activeUntil: "2026-12-01T00:00:00Z",
    })
  })

  test("пределы большого запроса — те, что назвала установка; не назвала или назвала вздор — их нет", () => {
    const request = { max_bytes: 8_388_608, piece_bytes: 783_360, max_pieces: 32, finish_seconds: 120 }
    expect(BuffSubscription.models({ ...reply, request }).request).toEqual({
      maxBytes: 8_388_608,
      pieceBytes: 783_360,
      maxPieces: 32,
      finishSeconds: 120,
    })
    expect(BuffSubscription.models(reply).request).toBeUndefined()
    expect(BuffSubscription.models({ ...reply, request: { ...request, piece_bytes: 0 } }).request).toBeUndefined()
    expect(BuffSubscription.models({ ...reply, request: { max_bytes: "16" } }).request).toBeUndefined()
    // Срок сервер может не назвать: он нужен только для слов.
    expect(BuffSubscription.models({ ...reply, request: { ...request, finish_seconds: null } }).request).toEqual({
      maxBytes: 8_388_608,
      pieceBytes: 783_360,
      maxPieces: 32,
    })
  })

  test("уровень по умолчанию, которого нет в списке, не называется", () => {
    expect(BuffSubscription.models({ ...reply, default: "genius", small: null }).default).toBeNull()
  })

  test("без подписки уровней нет; чужой статус читается как «нет подписки»", () => {
    const none = BuffSubscription.models({
      ok: true,
      tiers: [],
      default: null,
      small: null,
      subscription: { status: "odd" },
    })
    expect(none.tiers).toEqual([])
    expect(none.plan.status).toBe("none")
    expect(BuffSubscription.models(null).plan.status).toBe("none")
  })

  test("имя уровня и тарифа — на языке человека", () => {
    const [fast] = BuffSubscription.models(reply).tiers
    expect(BuffSubscription.tierName(fast!, "ru")).toBe("Сбалансированная")
    expect(BuffSubscription.tierName(fast!, "en")).toBe("Balanced")
    const plan = BuffSubscription.models(reply).plan
    expect(BuffSubscription.planName(plan, "ru")).toBe("Средний")
    expect(BuffSubscription.planName(plan, "en")).toBe("Plus")
    expect(BuffSubscription.planName({ ...plan, nameEn: null }, "en")).toBe("Средний")
    expect(BuffSubscription.planName({ ...plan, name: null, nameEn: null }, "ru")).toBeUndefined()
  })
})

describe("расход подписки", () => {
  const now = Date.parse("2026-11-24T10:00:00Z")
  const usage = BuffSubscription.usage(
    {
      ok: true,
      subscription: reply.subscription,
      windows: [
        { id: "5h", used_pct: 12, reset_at: "2026-11-24T12:30:00Z" },
        { id: "week", used_pct: 95.4, reset_at: null },
        { id: "", used_pct: 1 },
        { id: "month" },
      ],
    },
    "ivan",
  )

  test("ответ сервера → окна; окно без идентификатора или доли не показывается", () => {
    expect(usage.login).toBe("ivan")
    expect(usage.windows).toEqual([
      { id: "5h", usedPct: 12, resetAt: "2026-11-24T12:30:00Z" },
      { id: "week", usedPct: 95, resetAt: null },
    ])
  })

  test("окно, доля и время обновления — словами на обоих языках", () => {
    const [five, week] = usage.windows
    expect(BuffSubscription.windowLabel("5h")).toBe("5-hour limit")
    expect(BuffSubscription.windowLabel("5h", ru)).toBe("Лимит на 5 часов")
    expect(BuffSubscription.windowLabel("week", ru)).toBe("Лимит на неделю")
    expect(BuffSubscription.windowLabel("month", ru)).toBe("month")
    expect(BuffSubscription.usedLabel(five!, ru)).toBe("израсходовано 12 %")
    expect(BuffSubscription.resetLabel(five!, now)).toBe("resets in 2 h 30 min")
    expect(BuffSubscription.resetLabel(five!, now, ru)).toBe("обновится через 2 ч 30 мин")
    expect(BuffSubscription.resetLabel(week!, now, ru)).toBeUndefined()
    expect(BuffSubscription.resetLabel({ ...five!, resetAt: "2026-11-24T10:20:00Z" }, now, ru)).toBe(
      "обновится через 20 мин",
    )
    expect(BuffSubscription.resetLabel({ ...five!, resetAt: "2026-11-27T13:00:00Z" }, now, ru)).toBe(
      "обновится через 3 д 3 ч",
    )
    expect(BuffSubscription.resetLabel({ ...five!, resetAt: "2026-11-24T09:00:00Z" }, now, ru)).toBe(
      "обновится с минуты на минуту",
    )
  })

  test("короткая подпись — самое занятое окно; без действующей подписки — её состояние", () => {
    expect(BuffSubscription.shortLabel(usage, ru)).toBe("неделя · 95 %")
    expect(BuffSubscription.shortLabel(usage)).toBe("week · 95%")
    expect(BuffSubscription.shortLabel({ ...usage, plan: { ...usage.plan, status: "none" } }, ru)).toBe("подписки нет")
    expect(BuffSubscription.shortLabel({ ...usage, windows: [] }, ru)).toBeUndefined()
  })

  test("предупреждение — когда окно почти или совсем исчерпано", () => {
    expect(BuffSubscription.warning({ ...usage, windows: [usage.windows[0]!] }, now, ru)).toBeUndefined()
    expect(BuffSubscription.warning(usage, now, ru)).toBe("Лимит на неделю: израсходовано 95 %.")
    const spent = { ...usage, windows: [{ id: "5h", usedPct: 100, resetAt: "2026-11-24T12:30:00Z" }] }
    expect(BuffSubscription.warning(spent, now, ru)).toBe("Лимит на 5 часов исчерпан — обновится через 2 ч 30 мин.")
    expect(BuffSubscription.warning(spent, now)).toBe("5-hour limit is used up — resets in 2 h 30 min.")
  })

  // #1014: неизрасходованный остаток недели переносится — оба окна больше тарифных на carry_pct %.
  const carried = (carry_pct: unknown, windows: unknown[] = [{ id: "week", used_pct: 40, reset_at: null }]) =>
    BuffSubscription.usage({ ok: true, subscription: reply.subscription, windows, carry_pct }, "ivan")

  test("перенос остатка: целое число больше нуля; сервер старше поля или чужое значение — переноса нет", () => {
    expect(carried(40).carryPct).toBe(40)
    expect(carried(0).carryPct).toBe(0)
    expect(usage.carryPct).toBe(0)
    for (const odd of [undefined, null, "40", 12.5, -5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(carried(odd).carryPct).toBe(0)
  })

  test("строка о переносе — на обоих языках; без переноса и без окон её нет", () => {
    expect(BuffSubscription.carryLabel(carried(40), ru)).toBe(
      "Лимит увеличен на 40 % — перенесён неизрасходованный остаток прошлых недель.",
    )
    expect(BuffSubscription.carryLabel(carried(40))).toBe(
      "Limit raised by 40% — the unspent remainder of past weeks is carried over.",
    )
    expect(BuffSubscription.carryLabel(carried(0), ru)).toBeUndefined()
    expect(BuffSubscription.carryLabel(usage, ru)).toBeUndefined()
    expect(BuffSubscription.carryLabel(carried(40, []), ru)).toBeUndefined()
    // Служба старше окна поля не называет вовсе.
    const { carryPct: _, ...older } = carried(40)
    expect(BuffSubscription.carryLabel(older, ru)).toBeUndefined()
  })

  test("при увеличенном лимите доля — от него: 100 % — исчерпан, меньше — нет", () => {
    const now = Date.parse("2026-11-24T10:00:00Z")
    const spent = carried(40, [
      { id: "5h", used_pct: 30, reset_at: "2026-11-24T12:30:00Z" },
      { id: "week", used_pct: 100, reset_at: "2026-11-27T13:00:00Z" },
    ])
    expect(BuffSubscription.shortLabel(spent, ru)).toBe("неделя · 100 %")
    expect(BuffSubscription.warning(spent, now, ru)).toBe("Лимит на неделю исчерпан — обновится через 3 д 3 ч.")
    const almost = carried(40, [{ id: "week", used_pct: 99.9, reset_at: null }])
    expect(almost.windows[0]!.usedPct).toBe(99)
    expect(BuffSubscription.warning(almost, now, ru)).toBe("Лимит на неделю: израсходовано 99 %.")
  })

  // #1014: порог предупреждения и частоту проверки задаёт оператор (`hints`) — одни на сайт, телефон и компьютер.
  const hinted = (hints: unknown, used = 85) =>
    BuffSubscription.usage(
      {
        ok: true,
        subscription: reply.subscription,
        windows: [{ id: "week", used_pct: used, reset_at: null }],
        ...(hints === undefined ? {} : { hints }),
      },
      "ivan",
    )

  test("порог предупреждения — от сервера; сервер старше поля или чужое значение — прежние 90 %", () => {
    expect(BuffSubscription.warnAt(hinted({ warn_pct: 80, poll_seconds: 60 }))).toBe(80)
    expect(BuffSubscription.warnAt(hinted({ warn_pct: 1 }))).toBe(1)
    expect(BuffSubscription.warnAt(hinted({ warn_pct: 100 }))).toBe(100)
    for (const odd of [undefined, null, "x", {}, { warn_pct: 0 }, { warn_pct: 101 }, { warn_pct: "80" }, { warn_pct: Number.NaN }])
      expect(BuffSubscription.warnAt(hinted(odd))).toBe(BuffSubscription.LOW_PCT)
    expect(BuffSubscription.warnAt(usage)).toBe(90)
  })

  test("частота проверки — от сервера; сервер старше поля или чужое значение — прежняя", () => {
    const usual = 5 * 60_000
    expect(BuffSubscription.pollMs(hinted({ warn_pct: 80, poll_seconds: 60 }), usual)).toBe(60_000)
    expect(BuffSubscription.pollMs(hinted({ poll_seconds: 10 }), usual)).toBe(10_000)
    expect(BuffSubscription.pollMs(hinted({ poll_seconds: 3600 }), usual)).toBe(3_600_000)
    for (const odd of [undefined, {}, { poll_seconds: 9 }, { poll_seconds: 3601 }, { poll_seconds: "60" }, { poll_seconds: Number.NaN }])
      expect(BuffSubscription.pollMs(hinted(odd), usual)).toBe(usual)
    expect(BuffSubscription.pollMs(undefined, usual)).toBe(usual)
  })

  test("предупреждение и состояние окна идут за порогом сервера", () => {
    const now = Date.parse("2026-11-24T10:00:00Z")
    expect(BuffSubscription.warning(hinted({ warn_pct: 80 }), now, ru)).toBe("Лимит на неделю: израсходовано 85 %.")
    expect(BuffSubscription.warning(hinted({ warn_pct: 86 }), now, ru)).toBeUndefined()
    expect(BuffSubscription.warning(hinted(undefined), now, ru)).toBeUndefined()
    expect(BuffSubscription.warning(hinted(undefined, 90), now, ru)).toBe("Лимит на неделю: израсходовано 90 %.")
    expect(BuffSubscription.warning(hinted({ warn_pct: 100 }, 99), now, ru)).toBeUndefined()
    expect(BuffSubscription.warning(hinted({ warn_pct: 100 }, 100), now, ru)).toBe("Лимит на неделю исчерпан.")
    // Одно окно и вся подписка: спокойно, почти исчерпано, исчерпано.
    expect(BuffSubscription.tone(hinted({ warn_pct: 80 }))).toBe("low")
    expect(BuffSubscription.tone(hinted({ warn_pct: 86 }))).toBe("ok")
    expect(BuffSubscription.tone(hinted(undefined, 100))).toBe("exhausted")
    expect(BuffSubscription.tone({ ...hinted(undefined, 5), plan: { ...usage.plan, status: "grace" } })).toBe("exhausted")
    expect(BuffSubscription.tone({ ...usage, windows: [] })).toBe("ok")
    const mixed = { ...hinted({ warn_pct: 80 }), windows: [...usage.windows, { id: "x", usedPct: 100, resetAt: null }] }
    expect(mixed.windows.map((window) => BuffSubscription.windowTone(window, mixed))).toEqual(["ok", "low", "exhausted"])
  })

  test("состояние подписки — словами", () => {
    const plan = usage.plan
    expect(BuffSubscription.statusLabel(plan, ru)).toBe("действует")
    expect(BuffSubscription.statusLabel({ ...plan, status: "grace" }, ru)).toBe(
      "закончилась — идёт срок чтения, модели выключены",
    )
    expect(BuffSubscription.statusLabel({ ...plan, status: "blocked" }, ru)).toBe(
      "доступ остановлен — напишите в поддержку",
    )
  })
})

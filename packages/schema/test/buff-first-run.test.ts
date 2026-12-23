// Первый запуск (#457): что сказать, когда модели нет, сколько живёт код входа, шаги знакомства.
import { describe, expect, test } from "bun:test"
import { BuffFirstRun } from "../src/buff-first-run.js"
import { BuffI18n } from "../src/buff-i18n.js"

// #472: строки схемы — английские исходные; ожидания — по-русски, через общий каталог.
const ru: BuffI18n.T = (s, p) => BuffI18n.t("ru", s, p)

describe("what is missing to start", () => {
  test("nothing connected — the quiet offer to sign in (#1238)", () => {
    expect(BuffFirstRun.missing({ own: false, account: false })).toBe("sign-in")
  })
  // #562: своя модель — тоже модель; вход в Buff не обязателен.
  test("a model is there — nothing, signed in or not", () => {
    expect(BuffFirstRun.missing({ own: true, account: false })).toBeUndefined()
    expect(BuffFirstRun.missing({ own: true, account: true })).toBeUndefined()
  })
  // #966: без действующей подписки моделей у аккаунта нет.
  test("signed in without a subscription — connect something else or subscribe", () => {
    expect(BuffFirstRun.missing({ own: false, account: true })).toBe("connect")
    expect(ru(BuffFirstRun.NO_SUBSCRIPTION)).toBe(
      "Нет модели — у аккаунта Buff нет действующей подписки. Оформите её на сайте или подключите другой провайдер.",
    )
  })
  test("the offer names the service and the subscription", () => {
    expect(ru(BuffFirstRun.OFFER.text)).toBe("Войдите в Buff — модели по подписке code.buff.systems")
  })
  // #562: бесплатный уровень OpenCode виден и без всякого входа.
  test("a model to work with is any but OpenCode's free tier", () => {
    const free = [{ input: 0 }]
    const paid = [{ input: 1 }]
    expect(BuffFirstRun.ownModel({ providerID: "openrouter", cost: free })).toBe(true)
    expect(BuffFirstRun.ownModel({ providerID: "ollama", cost: [] })).toBe(true)
    expect(BuffFirstRun.ownModel({ providerID: "buff-account", cost: free })).toBe(true)
    expect(BuffFirstRun.ownModel({ providerID: "opencode", cost: paid })).toBe(true)
    expect(BuffFirstRun.ownModel({ providerID: "opencode", cost: free })).toBe(false)
  })
})

describe("the sign-in code", () => {
  test("how long it still holds, mm:ss", () => {
    expect(BuffFirstRun.codeLeft(600_000, 18_000)).toBe("9:42")
    expect(BuffFirstRun.codeLeft(600_000, 595_500)).toBe("0:05")
  })
  test("an expired code says so", () => {
    expect(BuffFirstRun.codeLeft(600_000, 600_000)).toBeUndefined()
    expect(BuffFirstRun.codeLeft(600_000, 700_000)).toBeUndefined()
  })
})

describe("the introduction", () => {
  test("three steps, each with a real effect", () => {
    expect(BuffFirstRun.STEPS.map((step) => ru(step.title))).toEqual([
      "Чем вы занимаетесь?",
      "Как будет выглядеть Buff Code?",
      "Что включить?",
    ])
  })
  test("the kind of work sets the permission mode and whether new sessions start in Plan", () => {
    expect(BuffFirstRun.ROLES.map((role) => [role.value, role.mode, role.plan])).toEqual([
      ["develop", "edit", false],
      ["review", "ask", true],
      ["documents", "ask", false],
    ])
  })
  test("themes are the three the interface has", () => {
    expect(BuffFirstRun.THEMES.map((theme) => theme.value)).toEqual(["system", "light", "dark"])
  })
})

// #472: у каждой строки знакомства и входа есть русский перевод.
test("every first-run string has a Russian translation", () => {
  const texts = [
    ...Object.values(BuffFirstRun.OFFER),
    BuffFirstRun.NO_MODEL,
    BuffFirstRun.NO_SUBSCRIPTION,
    BuffFirstRun.ACCOUNT_SHORT,
    BuffFirstRun.CODE_EXPIRED,
    BuffFirstRun.LINK_EXPIRED,
    ...BuffFirstRun.STEPS.flatMap((step) => [step.title, step.note]),
    // #972: the window's own step — how a chat is shown — and its row in the settings.
    BuffFirstRun.LAYOUT_STEP.title,
    BuffFirstRun.LAYOUT_STEP.note,
    ...BuffFirstRun.LAYOUTS.flatMap((layout) => [layout.title, layout.note]),
    // #595: the closing step — self-setup and self-extension.
    BuffFirstRun.SETUP_STEP.title,
    BuffFirstRun.SETUP_STEP.note,
    ...BuffFirstRun.SETUP_POINTS.flatMap((point) => [point.title, point.note]),
    BuffFirstRun.LAYOUT_SETTING.title,
    BuffFirstRun.LAYOUT_SETTING.note,
    ...BuffFirstRun.ROLES.flatMap((role) => [role.title, role.note]),
    ...BuffFirstRun.THEMES.map((theme) => theme.title),
    BuffFirstRun.MEMORY.title,
    BuffFirstRun.MEMORY.note,
    BuffFirstRun.ASK_FIRST.title,
    BuffFirstRun.ASK_FIRST.note,
  ]
  for (const text of texts) expect(ru(text)).not.toBe(text)
})

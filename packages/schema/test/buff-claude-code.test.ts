import { describe, expect, test } from "bun:test"
import { BuffClaudeCode } from "../src/buff-claude-code.js"
import { BuffI18n } from "../src/buff-i18n.js"
import { turnFailure } from "../src/buff-turn-failure.js"

// #1174: правила Claude Code, общие для окна, консоли и телефона.
describe("смена модели чата на Claude Code", () => {
  const refused = (current: string | undefined, target: string, started: boolean) =>
    BuffClaudeCode.switchRefused({ current, target, started })

  test("начатый чат другой модели на Claude Code не переключается", () => {
    expect(refused("buff-account", "claude-code", true)).toBe(true)
    expect(refused(undefined, "claude-code", true)).toBe(true)
  })
  test("чат без сообщений — можно", () => {
    expect(refused("buff-account", "claude-code", false)).toBe(false)
  })
  test("чат, чей последний ответ дал Claude Code, — можно: перенесённый или вернувшийся", () => {
    const claude = { type: "assistant", providerState: { session: "s1", uuid: "u1" } }
    const other = { type: "assistant" }
    expect(BuffClaudeCode.resumable([{ type: "user" }, claude, { type: "user" }])).toBe(true)
    expect(BuffClaudeCode.resumable([claude, { type: "user" }, other])).toBe(false)
    expect(BuffClaudeCode.resumable([{ type: "user" }])).toBe(false)
    expect(
      BuffClaudeCode.switchRefused({ current: undefined, target: "claude-code", started: true, resumable: true }),
    ).toBe(false)
  })
  test("с Claude Code на любую модель и между его моделями — можно", () => {
    expect(refused("claude-code", "buff-account", true)).toBe(false)
    expect(refused("claude-code", "claude-code", true)).toBe(false)
  })
})

describe("состояние Claude Code словами", () => {
  const base = { windows: [], apiKey: false }
  test("не установлен, без входа, вход подпиской", () => {
    expect(BuffClaudeCode.describe({ ...base, state: "missing" }, BuffI18n.english)).toBe(BuffClaudeCode.MISSING)
    expect(BuffClaudeCode.describe({ ...base, state: "signed-out" }, BuffI18n.english)).toBe(BuffClaudeCode.SIGNED_OUT)
    expect(
      BuffClaudeCode.describe({ ...base, state: "signed-in", method: "claude.ai", plan: "max" }, BuffI18n.english),
    ).toBe("Signed in · plan max")
  })
  test("вход истекает скоро — меньше трёх суток", () => {
    const now = Date.parse("2026-12-20T00:00:00Z")
    const status = (expires: string) => ({ state: "signed-in" as const, expires })
    expect(BuffClaudeCode.expiresSoon(status("2026-12-21T00:00:00Z"), now)).toBe(true)
    expect(BuffClaudeCode.expiresSoon(status("2027-01-06T00:00:00Z"), now)).toBe(false)
    expect(BuffClaudeCode.expiresSoon({ state: "signed-out" }, now)).toBe(false)
  })
})

describe("отказ хода Claude Code словами для человека", () => {
  const read = (type: string, message: string) =>
    turnFailure({ type, message }, BuffClaudeCode.PROVIDER, BuffI18n.english, "Claude Code")

  test("вход истёк — войти в самом Claude Code; действия «войти в Buff» нет", () => {
    const failure = read("provider.auth", "Login expired · Please run /login")
    expect(failure.text).toContain("Run claude in a terminal")
    expect(failure.text).toContain("Login expired")
    expect(failure.action).toBeUndefined()
  })
  test("Claude Code удалён, а чат остался на его модели — поставить его или выбрать другую модель", () => {
    const failure = read("provider.no-route", "Model unavailable: claude-code/haiku")
    expect(failure.text).toBe(
      "Claude Code is not installed on this computer or is switched off, and this chat runs on its model. Install it and sign in there, or switch it on in the provider settings — or choose another model for the chat.",
    )
    expect(failure.action).toBeUndefined()
  })
  test("лимит плана — ждать или сменить модель; про ключ и счёт провайдера ни слова", () => {
    const failure = read("provider.quota", "You've hit your weekly limit · resets 7pm")
    expect(failure.text).toContain("limit of your Claude Code plan")
    expect(failure.text).not.toContain("key")
    expect(failure.action).toBeUndefined()
  })
  test("сбой на стороне Claude и неожиданный выход", () => {
    expect(read("provider.internal", "Overloaded").text).toContain("Failure on the Claude side")
    expect(read("provider.transport", "exited with code 1").text).toContain("stopped unexpectedly")
  })
})

describe("подпись модели в списке выбора", () => {
  const t = BuffI18n.english
  test("у Claude Code — что работает через CLI; в начатом чужом чате — что только в новом", () => {
    const claude = { id: "claude-code", name: "Claude Code" }
    expect(BuffClaudeCode.modelHint(claude, false, t)).toBe("Claude Code · through the CLI")
    expect(BuffClaudeCode.modelHint(claude, true, t)).toBe("Claude Code · only in a new chat")
    expect(BuffClaudeCode.modelHint({ id: "openai", name: "OpenAI" }, false, t)).toBe("OpenAI")
    expect(BuffClaudeCode.modelHint(claude, false, t, true)).toBe("Claude Code · not signed in")
    expect(BuffClaudeCode.modelHint(claude, true, t, true)).toBe("Claude Code · only in a new chat")
    expect(BuffClaudeCode.modelHint({ id: "openai", name: "OpenAI" }, false, t, true)).toBe("OpenAI")
  })
})

describe("строка о Claude Code у поля ввода", () => {
  const t = BuffI18n.english
  const now = Date.parse("2026-12-20T12:00:00Z")
  const base = { windows: [{ id: "week", usedPct: 31, resetAt: null }], apiKey: false }
  test("нет программы, нет входа, вход истекает — об этом; иначе самое занятое окно", () => {
    expect(BuffClaudeCode.chatLabel({ ...base, state: "missing" }, now, t)).toBe("Claude Code: not installed")
    expect(BuffClaudeCode.chatLabel({ ...base, state: "signed-out" }, now, t)).toBe("Claude Code: not signed in")
    expect(BuffClaudeCode.chatLabel({ ...base, state: "signed-in", expires: "2026-12-21T10:00:00Z" }, now, t)).toBe(
      "Claude Code: sign in again soon",
    )
    expect(BuffClaudeCode.chatLabel({ ...base, state: "signed-in" }, now, t)).toBe("week · 31%")
    expect(BuffClaudeCode.chatLabel({ ...base, state: "signed-in", windows: [] }, now, t)).toBeUndefined()
  })
})

describe("лимиты плана Claude Code словами", () => {
  const t = BuffI18n.english
  const window = (id: string, usedPct: number) => ({ id, usedPct, resetAt: null })
  test("недельное окно модели названо с ней; самое занятое — коротко; пятичасового может не быть", () => {
    expect(BuffClaudeCode.windowLabel("week", t)).toBe("Weekly limit")
    expect(BuffClaudeCode.windowLabel("week:opus", t)).toBe("Weekly limit · opus")
    expect(BuffClaudeCode.shortLabel({ state: "signed-in", windows: [window("week", 30)] }, t)).toBe("week · 30%")
    expect(BuffClaudeCode.shortLabel({ state: "signed-in", windows: [window("week", 30), window("5h", 80)] }, t)).toBe(
      "5 h · 80%",
    )
    expect(BuffClaudeCode.shortLabel({ state: "signed-in", windows: [] }, t)).toBeUndefined()
    expect(BuffClaudeCode.shortLabel({ state: "signed-out", windows: [window("week", 30)] }, t)).toBeUndefined()
  })
  // #1239: платный расход сверх плана назывался внутренним именем — «extra_usage».
  test("дополнительное использование названо словами", () => {
    const ru: BuffI18n.T = (text, params) => BuffI18n.t("ru", text, params)
    const status = { state: "signed-in" as const, windows: [window("extra_usage", 99)] }
    expect(BuffClaudeCode.windowLabel("extra_usage", t)).toBe("Extra usage")
    expect(BuffClaudeCode.windowLabel("extra_usage", ru)).toBe("Дополнительное использование")
    expect(BuffClaudeCode.shortLabel(status, t)).toBe("extra usage · 99%")
    expect(BuffClaudeCode.shortLabel(status, ru)).toBe("доп. использование · 99 %")
    expect(BuffClaudeCode.phoneView({ ...status, apiKey: false }, 0, ru, "ru").chat).toEqual({
      text: "Claude Code — Дополнительное использование: израсходовано 99 %",
    })
  })
  test("лимиты плана первичнее дополнительного использования", () => {
    const status = (week: number) => ({
      state: "signed-in" as const,
      windows: [window("extra_usage", 99), window("5h", 10), window("week", week)],
      apiKey: false,
    })
    expect(BuffClaudeCode.shortLabel(status(30), t)).toBe("week · 30%")
    expect(BuffClaudeCode.phoneView(status(93), 0, t, "en").chat?.text).toBe("Claude Code — Weekly limit: 93% used")
    // О плане сказать нечего — тогда о расходе сверх него.
    expect(BuffClaudeCode.phoneView(status(30), 0, t, "en").chat?.text).toBe("Claude Code — Extra usage: 99% used")
  })
  test("папка сессии — её именем", () => {
    expect(BuffClaudeCode.folder("/home/dev/shop")).toBe("shop")
    expect(BuffClaudeCode.folder("C:\\work\\shop\\")).toBe("shop")
  })
})

describe("Claude Code на телефоне: слова машины на языке телефона", () => {
  const now = Date.parse("2026-12-20T12:00:00Z")
  const view = (status: BuffClaudeCode.Status, lang: "ru" | "en" = "en") =>
    BuffClaudeCode.phoneView(status, now, (text, params) => BuffI18n.t(lang, text, params), lang)
  const signedIn: BuffClaudeCode.Status = {
    state: "signed-in",
    version: "2.1.0",
    method: "claude.ai",
    plan: "max",
    expires: "2027-03-01T10:00:00Z",
    windows: [
      { id: "5h", usedPct: 12, resetAt: "2026-12-20T14:30:00Z" },
      { id: "week", usedPct: 40, resetAt: null },
    ],
    apiKey: false,
  }

  test("вход есть: состояние, версия, срок входа, окна — как в окне", () => {
    expect(view(signedIn)).toEqual({
      state: "signed-in",
      line: "Signed in · plan max",
      version: "version 2.1.0",
      expires: "Sign-in valid until Mar 1, 2027",
      warn: [],
      notes: [],
      windows: [
        { id: "5h", label: "5-hour limit", usedPct: 12, used: "12% used", reset: "resets in 2 h 30 min", tone: "ok" },
        { id: "week", label: "Weekly limit", usedPct: 40, used: "40% used", reset: "not started yet", tone: "ok" },
      ],
      about:
        "Its models are in the model list while Claude Code is installed. Buff Code starts your own Claude Code and never reads or keeps its sign-in.",
    })
    expect(view(signedIn, "ru")).toMatchObject({ line: "Вход выполнен · план max", version: "версия 2.1.0" })
  })
  test("плана без пятичасового окна — одно окно; окна не названы — их нет и в чате сказать нечего", () => {
    expect(view({ ...signedIn, windows: [signedIn.windows[1]!] }).windows.map((w) => w.id)).toEqual(["week"])
    expect(view({ ...signedIn, windows: [] })).toMatchObject({ windows: [] })
    expect(view({ ...signedIn, windows: [] }).chat).toBeUndefined()
  })
  test("в чате — только то, что требует внимания: нет программы, входа, вход истекает, окно на исходе", () => {
    expect(view(signedIn).chat).toBeUndefined()
    expect(view({ ...signedIn, state: "missing" }).chat).toEqual({
      text: "Claude Code: not installed",
      lead: "Install Claude Code on the computer and sign in there, or choose another model for the chat.",
    })
    expect(view({ ...signedIn, state: "signed-out" }).chat).toEqual({
      text: "Claude Code: not signed in",
      lead: "Run claude in a terminal on the computer and sign in there.",
    })
    const soon = view({ ...signedIn, expires: "2026-12-21T10:00:00Z" })
    expect(soon.warn).toEqual(["The sign-in to Claude Code expires soon. Run claude in a terminal and sign in again."])
    expect(soon.chat).toEqual({
      text: "Claude Code: sign in again soon",
      lead: "Run claude in a terminal on the computer and sign in again.",
    })
    const low = view({ ...signedIn, windows: [{ id: "week", usedPct: 93, resetAt: "2026-12-22T12:00:00Z" }] })
    expect(low.windows[0]).toMatchObject({ tone: "low" })
    expect(low.chat).toEqual({ text: "Claude Code — Weekly limit: 93% used", lead: "resets in 2 d 0 h" })
    const out = view({ ...signedIn, windows: [{ id: "5h", usedPct: 100, resetAt: "2026-12-20T12:20:00Z" }] })
    expect(out.chat).toEqual({ text: "Claude Code — 5-hour limit is used up", lead: "resets in 20 min" })
  })
  test("задан ключ API — сказано, что лимиты плана не расходуются", () => {
    expect(view({ ...signedIn, apiKey: true }).notes).toEqual([
      "ANTHROPIC_API_KEY is set: Claude Code bills requests to that key, not to the plan limits",
    ])
  })
})

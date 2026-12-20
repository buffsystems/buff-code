import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { statusLabel, statusRows } from "../../src/feature-plugins/buff/claude-code"
import { adoptLocale } from "../../src/feature-plugins/buff/locale-state"

// #1174: Claude Code в консоли — строка состояния чата и /claude.
const now = Date.parse("2026-12-20T12:00:00Z")
const signedIn: BuffClaudeCode.Status = {
  state: "signed-in",
  version: "2.1.346",
  method: "claude.ai",
  plan: "max",
  expires: "2027-01-06T10:00:00Z",
  windows: [{ id: "week", usedPct: 31, resetAt: "2026-12-20T18:30:00Z" }],
  apiKey: false,
}

beforeEach(() => adoptLocale("en"))
afterEach(() => adoptLocale("ru"))

describe("Claude Code в консоли", () => {
  test("строка состояния: самое занятое окно; пятичасового окна у плана может не быть", () => {
    expect(statusLabel(signedIn, now)).toBe("week · 31%")
    expect(statusLabel({ ...signedIn, windows: [] }, now)).toBeUndefined()
  })
  test("входа нет или он скоро истечёт — строка говорит об этом, а не о лимите", () => {
    expect(statusLabel({ ...signedIn, state: "signed-out" }, now)).toBe("Claude Code: not signed in")
    expect(statusLabel({ ...signedIn, expires: "2026-12-21T10:00:00Z" }, now)).toBe("Claude Code: sign in again soon")
  })
  test("/claude: вход, версия, срок и окна — рядами; без установленного Claude Code — что его нет", () => {
    const rows = statusRows(signedIn, now)
    expect(rows[0]).toEqual({ title: "Claude Code", description: "Signed in · plan max · version 2.1.346" })
    expect(rows.map((row) => row.description)).toContain("31% · resets in 6 h 30 min")
    expect(rows.some((row) => row.description.startsWith("Sign-in valid until"))).toBe(true)
    expect(statusRows({ state: "missing", windows: [], apiKey: false }, now)).toEqual([
      { title: "Claude Code", description: "" },
      { title: "", description: "Claude Code is not installed on this computer" },
    ])
  })
})

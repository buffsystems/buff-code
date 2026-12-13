// Инструменты для команд в Windows (#1135): что сказать человеку в полосе и в настройках.
import { describe, expect, test } from "bun:test"
import { BuffI18n } from "../src/buff-i18n.js"
import { BuffWindowsTools } from "../src/buff-windows-tools.js"

const en: BuffI18n.T = (s, p) => BuffI18n.t("en", s, p)
const ru: BuffI18n.T = (s, p) => BuffI18n.t("ru", s, p)
const parts = [
  { name: "git", source: "ours" },
  { name: "python", source: "ours" },
  { name: "utils", source: "ours" },
] as const

describe("полоса над полем ввода", () => {
  test("молчит, пока всё готово, набор не нужен или убран", () => {
    for (const state of ["off", "ready", "removed"] as const)
      expect(BuffWindowsTools.notice({ state, parts }, en)).toBeUndefined()
  })

  test("тихо показывает ход загрузки в процентах", () => {
    const notice = BuffWindowsTools.notice({ state: "downloading", parts, received: 25, total: 100 }, ru)
    expect(notice?.tone).toBe("info")
    expect(notice?.text).toContain("25%")
    expect(notice?.text).toContain("PowerShell")
    expect(notice?.text).not.toMatch(/\b(Getting|Until)\b/)
  })

  test("сбой — предупреждение с причиной; модель тем временем в PowerShell", () => {
    const network = BuffWindowsTools.notice({ state: "failed", parts, reason: "network" }, ru)
    expect(network?.tone).toBe("warning")
    expect(network?.text).toContain("buff.systems")
    expect(BuffWindowsTools.notice({ state: "failed", parts, reason: "locked" }, en)?.text).toContain("antivirus")
    expect(BuffWindowsTools.notice({ state: "failed", parts, reason: "checksum" }, en)?.text).toContain("damaged")
  })
})

describe("строка в настройках", () => {
  test("своё у человека — наш набор не нужен", () => {
    const own = parts.map((part) => ({ ...part, source: "user" as const }))
    expect(BuffWindowsTools.summary({ state: "ready", parts: own }, ru)).toBe("Не нужны: используются ваши.")
  })

  test("установлен, качается, убран", () => {
    expect(BuffWindowsTools.summary({ state: "ready", parts }, ru)).toBe("Установлены.")
    expect(BuffWindowsTools.summary({ state: "downloading", parts, received: 1, total: 3 }, en)).toBe(
      "Downloading… 33%",
    )
    expect(BuffWindowsTools.summary({ state: "removed", parts }, en)).toContain("Removed")
  })
})

describe("уведомления консоли", () => {
  const downloading = { state: "downloading" as const, parts, received: 10, total: 100 }
  const failed = { state: "failed" as const, parts, reason: "network" as const }

  test("начало загрузки — один раз, без процентов", () => {
    const first = BuffWindowsTools.announce(undefined, downloading, ru)
    expect(first?.variant).toBe("info")
    expect(first?.message).not.toContain("%")
    expect(BuffWindowsTools.announce(downloading, { ...downloading, received: 50 }, ru)).toBeUndefined()
    expect(BuffWindowsTools.announce({ state: "unpacking", parts }, downloading, ru)).toBeUndefined()
  })

  test("сбой — один раз на причину", () => {
    expect(BuffWindowsTools.announce(downloading, failed, en)?.variant).toBe("warning")
    expect(BuffWindowsTools.announce(failed, failed, en)).toBeUndefined()
    expect(BuffWindowsTools.announce(failed, { ...failed, reason: "locked" }, en)?.message).toContain("antivirus")
  })

  test("готово и прочее — тихо", () => {
    expect(BuffWindowsTools.announce(downloading, { state: "ready", parts }, en)).toBeUndefined()
    expect(BuffWindowsTools.announce(undefined, { state: "off", parts: [] }, en)).toBeUndefined()
  })
})

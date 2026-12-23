// Язык разовых команд (#472): тот, что выбран в окне, — его хранит служба; пока не выбран или
// служба не ответила — русский.
import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { followLocale, t } from "../src/buff/locale"

describe("язык разовых команд", () => {
  beforeEach(() => followLocale(async () => "ru"))
  // The language is the process's: the next test files expect the default.
  afterAll(() => followLocale(async () => "ru"))

  test("по умолчанию — русский", () => {
    expect(t("Sign-in failed")).toBe("Вход не удался")
  })

  test("язык берётся у службы", async () => {
    await followLocale(async () => "en")
    expect(t("Sign-in failed")).toBe("Sign-in failed")
  })

  test("служба не ответила — язык прежний", async () => {
    await followLocale(async () => "en")
    await followLocale(() => Promise.reject(new Error("down")))
    expect(t("Sign-in failed")).toBe("Sign-in failed")
  })
})

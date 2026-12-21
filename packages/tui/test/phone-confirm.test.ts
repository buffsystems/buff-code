// Seen live (#640): by QR the console asked to compare a code the phone never shows — the QR
// carried the secret. By QR it asks to confirm the phone itself; by link and code, the SAS.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { adoptLocale, currentLocale } from "../src/feature-plugins/buff/locale-state"
import { pairByLink, pairConfirm } from "../src/feature-plugins/buff/phone-note"

// The words are compared in English; the process language defaults to Russian (#472) and is one
// for the whole test run — it goes back afterwards.
const before = currentLocale()
beforeAll(() => adoptLocale("en"))
afterAll(() => adoptLocale(before))

describe("pairConfirm", () => {
  test("by QR: confirm the phone by its name, no code", () => {
    expect(pairConfirm("qr", "Pixel", "482913")).toEqual({
      prompt: "The phone «Pixel» asks to connect by the QR code. If it is your phone, press Enter.",
      keys: "Enter — it is my phone · n — not my phone",
    })
  })
  test("by link and code: compare the six digits", () => {
    expect(pairConfirm("code", "Pixel", "482913")).toEqual({
      prompt: "The phone «Pixel» shows a code. If it is the same as this one, press Enter.",
      code: "482 913",
      keys: "Enter — it matches · n — not my phone",
    })
  })
})

// Seen live (#1187): «Open the link on the phone» sent the person to a browser, where the link is a 404.
describe("pairByLink", () => {
  test("the link and the code go into the Buff app, not a browser", () => {
    expect(pairByLink()).toBe(
      "Open Buff on the phone and enter this link and the code there. Opened on the phone, the link takes you to the app.",
    )
  })
  test("the same in Russian", () => {
    adoptLocale("ru")
    expect(pairByLink()).toBe(
      "Откройте приложение Buff на телефоне и введите там эту ссылку и код. Если открыть ссылку на телефоне, она приведёт в приложение.",
    )
    adoptLocale("en")
  })
})

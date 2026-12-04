// Отказ входа в окне подключения (#458): причина — текстом, адрес — на месте, повтор — одним нажатием.
import { expect, test } from "bun:test"
import { codeFailure, signInFailure } from "./sign-in-failure"
import { BuffI18n } from "@opencode/schema/buff-i18n"

const ru: BuffI18n.T = (s, p) => BuffI18n.t("ru", s, p)

const refused = { _tag: "InvalidRequestError", kind: "integration_authorization", message: "Коннектор не отвечает." }

test("the server's refusal reads as its message, never as [object Object]", () => {
  expect(signInFailure(refused, { address: "https://c.local" }).message).toBe("Коннектор не отвечает.")
  expect(signInFailure(new Error("сеть недоступна"), undefined).message).toBe("сеть недоступна")
})

test("a refusal with nothing to read still says something", () => {
  expect(signInFailure({}, undefined, ru).message).toBe("Не удалось войти. Повторите попытку.")
  expect(signInFailure(undefined, undefined).message).toBe("Could not sign in. Try again.")
})

test("a sign-in that asked for an address goes back to the form with the address kept", () => {
  expect(signInFailure(refused, { connector: "https://c.local" })).toEqual({
    back: "form",
    message: "Коннектор не отвечает.",
    answer: { connector: "https://c.local" },
  })
})

test("a sign-in with no form shows the reason with a retry", () => {
  expect(signInFailure(refused, undefined)).toEqual({ back: "error", message: "Коннектор не отвечает." })
})

// #1087: a pasted code whose attempt is gone read «[object Object]» under the field.
const gone = {
  _tag: "IntegrationAttemptNotFoundError",
  integrationID: "buff-account",
  attemptID: "a",
  message: "OAuth attempt not found: a",
}

test("a pasted code whose sign-in attempt is gone says the link is no longer valid, in the window's language", () => {
  expect(codeFailure(gone, ru, "Неверный код")).toEqual({
    expired: true,
    message: "Ссылка и код входа больше не действуют — получите новую ссылку.",
  })
  expect(codeFailure(gone, BuffI18n.english, "Invalid code").message).toBe(
    "The sign-in link and code are no longer valid — get a new link.",
  )
})

test("a refused code reads as the server's words, or the invalid-code text — never [object Object]", () => {
  expect(codeFailure(refused, ru, "Неверный код")).toEqual({ expired: false, message: "Коннектор не отвечает." })
  expect(codeFailure({}, ru, "Неверный код")).toEqual({ expired: false, message: "Неверный код" })
})

test("an attempt gone while waiting reads as the expired link, not the service's technical words", () => {
  expect(signInFailure(gone, undefined, ru).message).toBe(
    "Ссылка и код входа больше не действуют — получите новую ссылку.",
  )
})

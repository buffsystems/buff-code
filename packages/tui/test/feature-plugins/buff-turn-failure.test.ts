// Ошибка хода в консоли (#458): та же причина словами, что и в окне, и чем её исправить здесь.
import { expect, test } from "bun:test"
import {
  consoleTurnFailure,
  failedBeforeAnswer,
  filesFailure,
  keyFailure,
  settleKeyFailure,
} from "../../src/feature-plugins/buff/turn-failure"

// #1238: чат на модели организации — входа через компанию больше нет, команды для него тоже.
test("a chat on an organisation's model says to choose another model", () => {
  expect(consoleTurnFailure({ type: "provider.no-route", message: "Model unavailable" }, "buff")).toEqual({
    text: "Этот чат шёл на модели вашей организации, а входа через компанию в Buff Code больше нет. Выберите другую модель.",
    hint: "↑ — вернуть сообщение в поле ввода",
  })
})

test("any other failure offers to send the message again", () => {
  expect(consoleTurnFailure({ type: "provider.internal", message: "upstream timeout", status: 502 }, "openai", "OpenAI")).toEqual({
    text: "Сбой на стороне OpenAI (ответ 502: upstream timeout). Повторите позже.",
    hint: "↑ — вернуть сообщение в поле ввода",
  })
})

// #562: отказ своего провайдера — его имя, чья проблема и команда, которой меняют ключ.
test("a key the own provider rejects says how to replace it", () => {
  const failure = consoleTurnFailure({ type: "provider.auth", message: "User not found.", status: 401 }, "openrouter", "OpenRouter")
  expect(failure.text).toStartWith("OpenRouter отклонил ключ (ответ 401: User not found).")
  expect(failure.hint).toBe("/connect — заменить ключ провайдера · ↑ — вернуть сообщение в поле ввода")
  expect(consoleTurnFailure({ type: "provider.no-route", message: "Model unavailable" }, "litellm").hint).toBe(
    "/connect — подключить провайдера · ↑ — вернуть сообщение в поле ввода",
  )
})

// Ход, упавший до первого шага модели: под сообщением человека раньше не было ничего.
const user = (id: string) => ({ id, type: "user" as const })
const idle = (outcome: string) => ({ id: "idle", type: "idle" as const, outcome })

test("a message whose turn failed before any answer is marked", () => {
  expect(failedBeforeAnswer([user("a"), idle("failed")], "a")).toBe(true)
  // Служебные отметки между сообщением и неудачей не в счёт.
  expect(failedBeforeAnswer([user("a"), { id: "n", type: "system" }, idle("failed")], "a")).toBe(true)
})

test("an answered, finished, interrupted or still running turn is not", () => {
  expect(failedBeforeAnswer([user("a"), { id: "b", type: "assistant" }, idle("failed")], "a")).toBe(false)
  expect(failedBeforeAnswer([user("a"), idle("succeeded")], "a")).toBe(false)
  expect(failedBeforeAnswer([user("a"), idle("interrupted")], "a")).toBe(false)
  expect(failedBeforeAnswer([user("a")], "a")).toBe(false)
  expect(failedBeforeAnswer([user("a"), user("b"), idle("failed")], "a")).toBe(false)
})

// #562: /connect после отказа ключа открывает сразу того провайдера, чей ключ отклонён.
test("the provider whose key the last turn was refused on is found", () => {
  const assistant = (providerID: string, error?: { type: string; message: string; status?: number }, id = "msg_a") => ({
    id,
    type: "assistant" as const,
    model: { providerID, id: "m" },
    ...(error ? { error } : {}),
  })
  const refused = { type: "provider.auth", message: "User not found.", status: 401 }
  expect(keyFailure([assistant("openrouter", refused)])).toEqual({ providerID: "openrouter", rejected: true, messageID: "msg_a" })
  expect(keyFailure([assistant("litellm", { type: "provider.no-route", message: "x" })])).toEqual({
    providerID: "litellm",
    rejected: false,
    messageID: "msg_a",
  })
  // Новый ключ уже добавлен в ответ на этот отказ — он больше не помечает запись.
  settleKeyFailure("msg_settled")
  expect(keyFailure([assistant("openrouter", refused, "msg_settled")])).toBeUndefined()
  // Последний ход прошёл — чинить нечего; у модели организации (#1238) ключа нет.
  expect(keyFailure([assistant("openrouter", refused), { id: "u", type: "user" }, assistant("openrouter")])).toBeUndefined()
  expect(keyFailure([assistant("buff", refused)])).toBeUndefined()
  expect(keyFailure([])).toBeUndefined()
})

// #757: модель отвергла запрос с файлами — подсказка называет три пути дальше командами консоли.
const withFiles = {
  type: "provider.invalid-request",
  message: "Image input is not supported",
  status: 400,
  attachments: [{ name: "logo.png", mime: "image/png" }],
}

test("a refusal with files names the commands that go on without them", () => {
  const failure = consoleTurnFailure(withFiles, "litellm", "LiteLLM")
  expect(failure.text).toStartWith("Модель не приняла запрос с файлами logo.png")
  expect(failure.hint).toBe(
    "/files-code — разобрать файлы кодом · /models — модель, которая их читает, затем ↑ · /files-skip — продолжить без файлов",
  )
})

test("the files of the last turn are found only while it is the last one", () => {
  const failed = { id: "a1", type: "assistant", model: { providerID: "litellm" }, error: withFiles }
  expect(filesFailure([{ id: "u1", type: "user" }, failed])).toEqual({
    names: ["logo.png"],
    formats: ["image"],
  })
  // After a failed turn the service adds its marks (idle): the turn is still the last one.
  expect(filesFailure([{ id: "u1", type: "user" }, failed, { id: "i1", type: "idle" }])).toEqual({
    names: ["logo.png"],
    formats: ["image"],
  })
  expect(filesFailure([failed, { id: "u2", type: "user" }, { id: "a2", type: "assistant" }])).toBeUndefined()
  expect(filesFailure([failed, { id: "u2", type: "user" }])).toBeUndefined()
  expect(
    filesFailure([{ id: "a3", type: "assistant", error: { type: "provider.rate-limit", message: "x" } }]),
  ).toBeUndefined()
})

// Длинный чат (#1145): настройки, пороги и вопрос перед продолжением после паузы.
import { expect, test } from "bun:test"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"

test("without settings the defaults hold: 100 thousand tokens, 30 minutes, 2 thousand tokens a message", () => {
  expect(BuffLongChat.settings([])).toEqual({
    warnings: true,
    tokens: 100_000,
    idleMinutes: 30,
    userMessageTokens: 2000,
    pause: "ask",
  })
  expect(BuffLongChat.settings([undefined])).toEqual(BuffLongChat.DEFAULTS)
})

test("each key comes from the highest section that has it", () => {
  expect(
    BuffLongChat.settings([
      { long_chat_tokens: 50_000, long_chat_idle_minutes: 10 },
      { long_chat_warnings: false, long_chat_idle_minutes: 60, long_chat_pause: "continue" },
    ]),
  ).toEqual({ warnings: false, tokens: 50_000, idleMinutes: 60, userMessageTokens: 2000, pause: "continue" })
})

test("a zero length of the kept message means the default, not an empty message", () => {
  expect(BuffLongChat.settings([{ compress_user_message_tokens: 0 }]).userMessageTokens).toBe(2000)
})

test("a chat is long from the threshold on, and never while the warnings are off", () => {
  const settings = BuffLongChat.DEFAULTS
  expect(BuffLongChat.long(99_999, settings)).toBe(false)
  expect(BuffLongChat.long(100_000, settings)).toBe(true)
  expect(BuffLongChat.long(500_000, { ...settings, warnings: false })).toBe(false)
})

test("a pause counts from the last answer, from the set number of minutes on", () => {
  const settings = BuffLongChat.DEFAULTS
  const answered = 1_000_000
  expect(BuffLongChat.idle(answered, answered + 29 * 60_000, settings)).toBe(false)
  expect(BuffLongChat.idle(answered, answered + 30 * 60_000, settings)).toBe(true)
  expect(BuffLongChat.idle(undefined, answered, settings)).toBe(false)
})

test("the question offers to shorten or to continue as is, with no answer of one's own", () => {
  const [field] = BuffLongChat.fields()
  expect(field.options.map((option) => option.value)).toEqual([BuffLongChat.COMPRESS, BuffLongChat.CONTINUE])
  expect(field.custom).toBe(false)
  expect(BuffLongChat.compress({ [BuffLongChat.FIELD]: BuffLongChat.COMPRESS })).toBe(true)
  expect(BuffLongChat.compress({ [BuffLongChat.FIELD]: BuffLongChat.CONTINUE })).toBe(false)
  expect(BuffLongChat.compress({})).toBe(false)
})

test("every word of the warnings is in Russian too", () => {
  const ru: BuffI18n.T = (text, params) => BuffI18n.t("ru", text, params)
  const [field] = BuffLongChat.fields(ru)
  expect(field.description).toStartWith("Этот разговор длинный")
  expect(field.options.map((option) => option.label)).toEqual(["Сократить и продолжить", "Продолжить как есть"])
  expect(BuffLongChat.switchWarning(ru)).toEqual({
    title: "Длинный чат",
    text: "Смена режима посреди длинного разговора один раз обойдётся дорого: помощнику придётся заново прочитать весь разговор. Если хотите что-то настроить, лучше начать новый чат.",
    newChat: "Начать новый чат",
    switchAnyway: "Всё равно переключить",
    cancel: "Отмена",
  })
})

test("«don't ask again» rides beside the answer: split off, checked, absent from old clients (#1157)", () => {
  expect(BuffLongChat.remembered({ q0: "compress" })).toEqual({ answer: { q0: "compress" } })
  expect(BuffLongChat.remembered({ q0: "continue", remember: "chat" })).toEqual({
    answer: { q0: "continue" },
    remember: "chat",
  })
  expect(BuffLongChat.remembered({ q0: "continue", remember: "x" }).invalid).toContain("remember")
  expect(BuffLongChat.answerOf({ q0: "compress" })).toBe("compress")
  expect(BuffLongChat.answerOf({})).toBe("continue")
})

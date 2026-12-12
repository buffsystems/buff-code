// «Пригласить друга» (#976): как окно читает ответы службы.
import { expect, test } from "bun:test"
import { BuffInvite } from "../src/buff-invite.js"

test("the section reads the service's reply; unknown states are left out", () => {
  const got = BuffInvite.info({
    ok: true,
    on: true,
    discount_rub: 500,
    letters_left: 9,
    link: "https://code.buff.systems/i/K7QM-2XPA",
    code: "K7QM-2XPA",
    name: "Иван Петров",
    own_masked: "iv***@mail.ru",
    invited: [
      { who: "an***@ya.ru", at: "2026-12-01T10:00:00Z", state: "paid" },
      { who: null, at: "2026-12-02T10:00:00Z", state: "joined" },
      { who: "x", at: "2026-12-03T10:00:00Z", state: "weird" },
    ],
    discounts: [500, "x"],
    inviter: { name: "Анна" },
    may_enter_code: false,
  })
  expect(got.on).toBe(true)
  expect(got.discountRub).toBe(500)
  expect(got.invited).toEqual([
    { who: "an***@ya.ru", at: "2026-12-01T10:00:00Z", state: "paid" },
    { who: null, at: "2026-12-02T10:00:00Z", state: "joined" },
  ])
  expect(got.discounts).toEqual([500])
  expect(got.inviter).toEqual({ name: "Анна" })
  expect(BuffInvite.info({ ok: true, code: "A" })).toMatchObject({ on: false, link: null, inviter: null })
})

test("a code is read as typed, pasted or inside the link", () => {
  expect(BuffInvite.code("k7qm 2xpa")).toBe("K7QM-2XPA")
  expect(BuffInvite.code("https://code.buff.systems/i/K7QM-2XPA?x=1")).toBe("K7QM-2XPA")
  expect(BuffInvite.code("K7QM-2XP0")).toBeNull()
})

test("the answers to a letter and a code keep only the known outcomes", () => {
  expect(BuffInvite.sent({ result: "repeat", date: "2026-12-01" })).toEqual({ result: "repeat", date: "2026-12-01" })
  expect(BuffInvite.entered({ result: "own", name: null })).toEqual({ result: "own", name: null })
  expect(BuffInvite.entered({ result: "zzz" }).result).toBe("not_found")
})

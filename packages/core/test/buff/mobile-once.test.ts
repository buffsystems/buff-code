// Команда с номером выполняется один раз, повтор получает тот же ответ (cloud-front#1230).
import { expect, test } from "bun:test"
import { RefusalError, type DeviceRecord, type Reply } from "@buff/mobile-protocol"
import { onceOnly } from "../../src/buff/mobile/once"

const phone = (device: string): DeviceRecord => ({
  peer: "m",
  device,
  dh: "x",
  display: "Pixel",
  pairId: "P1",
  created: 1,
  login: "owner",
  org: null,
})

function rig(answer: (n: number) => Promise<Reply> = async (n) => ({ ok: true, n })) {
  const clock = { now: 1000 }
  let ran = 0
  const exec = onceOnly(
    () => answer(++ran),
    () => clock.now,
  )
  return { exec, clock, ran: () => ran }
}

test("a repeat gets the first answer, also while the command still runs", async () => {
  let finish = () => {}
  const r = rig((n) => new Promise((done) => (finish = () => done({ ok: true, n }))))
  const first = r.exec(phone("a"), "session.remove", { session: "s", once: "x" })
  const during = r.exec(phone("a"), "session.remove", { session: "s", once: "x" })
  finish()
  expect(await first).toEqual({ ok: true, n: 1 })
  expect(await during).toEqual({ ok: true, n: 1 })
  expect(await r.exec(phone("a"), "session.remove", { session: "s", once: "x" })).toEqual({ ok: true, n: 1 })
  expect(r.ran()).toBe(1)
})

test("a refusal is repeated in the same words", async () => {
  const r = rig(async () => {
    throw new RefusalError("the chat is working")
  })
  const say = () => r.exec(phone("a"), "session.move", { once: "x" })
  await expect(say()).rejects.toThrow("the chat is working")
  await expect(say()).rejects.toThrow("the chat is working")
  expect(r.ran()).toBe(1)
})

test("another number, another device or no number is another command", async () => {
  const r = rig()
  await r.exec(phone("a"), "session.prompt", { once: "x" })
  await r.exec(phone("a"), "session.prompt", { once: "y" })
  await r.exec(phone("b"), "session.prompt", { once: "x" })
  await r.exec(phone("a"), "session.prompt", {})
  await r.exec(phone("a"), "session.prompt", {})
  expect(r.ran()).toBe(5)
})

test("an answer is let go ten minutes after it was ready", async () => {
  const r = rig()
  await r.exec(phone("a"), "session.pin", { once: "x" })
  r.clock.now += 599
  await r.exec(phone("a"), "session.pin", { once: "x" })
  expect(r.ran()).toBe(1)
  r.clock.now += 2
  await r.exec(phone("a"), "session.pin", { once: "x" })
  expect(r.ran()).toBe(2)
})

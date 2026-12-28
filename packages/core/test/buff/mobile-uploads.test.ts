import { expect, test } from "bun:test"
import { Uploads } from "../../src/buff/mobile/uploads"

const part = (up: Uploads, id: string, seq: number, of: number) =>
  (up.of(id, { name: "a.step", mime: "m", parts: [], of }).parts[seq] = `p${seq}`)
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))

test("срок файла идёт от последней его части: медленная загрузка его не теряет (#1296)", async () => {
  const up = new Uploads(100)
  for (let i = 0; i < 4; i++) {
    part(up, "a", i, 4)
    await nap(40)
  }
  expect(up.take("a")?.parts).toEqual(["p0", "p1", "p2", "p3"])
  expect(up.take("a")).toBeUndefined()
  part(up, "b", 0, 1)
  await nap(150)
  expect(up.take("b")).toBeUndefined()
})

test("части разной нарезки не смешиваются; годится набор, собравшийся целиком", () => {
  const up = new Uploads()
  part(up, "a", 0, 2)
  part(up, "a", 0, 3)
  expect(up.take("a")).toBeUndefined()
  part(up, "a", 1, 3)
  part(up, "a", 2, 3)
  expect(up.take("a")?.of).toBe(3)
  part(up, "a", 0, 1)
  up.drop("a")
  expect(up.take("a")).toBeUndefined()
})

import { expect, test } from "bun:test"
import { mkdtemp, readdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { putPart, Uploads } from "../../src/buff/mobile/uploads"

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

test("части большого файла лежат на диске; не дождался сообщения — убираются (#1303)", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "uploads-"))
  const up = new Uploads(60)
  await putPart(root, up.of("a", { name: "a", mime: "m", parts: [], of: 2 }), 0, new Uint8Array(4))
  expect(await readdir(root)).toHaveLength(1)
  await nap(150)
  expect(await readdir(root)).toHaveLength(0)
})

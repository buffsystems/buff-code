// Buff (#1296): байты файлов публичной ссылки — посылками через файловый шлюз, а не каналом телефонов.
import { describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { openParcel, openParcels, type ParcelIo, type ShareFileChunk } from "@buff/mobile-protocol"
import { SharedFiles } from "../../src/buff/share/files"

const KB = 1024
const settle = (ms = 5) => new Promise((done) => setTimeout(done, ms))

function rig(wait: { heldMs?: number; waitMs?: number } = {}) {
  const there = new Map<string, Uint8Array>()
  const state = { up: true, slowMs: 0, parcels: 0, loads: 0 }
  const answer = async () => {
    if (state.slowMs) await settle(state.slowMs)
    if (!state.up) throw new Error("network")
    return { status: 200 }
  }
  const io: ParcelIo = {
    // Посылка поднимается кусками по скорости линии; целой её делает «done».
    put: async (url, _token, body) => {
      const id = url.split("/").at(-2)!
      if (url.endsWith("/0")) state.parcels++
      there.set(id, new Uint8Array(Buffer.concat([url.endsWith("/0") ? new Uint8Array() : there.get(id)!, body])))
      return answer()
    },
    post: async () => answer(),
    get: async () => ({ status: 404, bytes: new Uint8Array() }),
    del: async (url) => (there.delete(url.split("/").at(-1)!), { status: 200 }),
  }
  const parcels = openParcels({ base: "https://code.t", io, token: () => "t", now: () => Date.now() })
  const files = new SharedFiles(parcels, wait)
  const load = (bytes: Uint8Array) => async () => {
    state.loads++
    return { file: { id: "m:0", name: "a.step", mime: "model/step", size: bytes.length }, bytes }
  }
  const bytesOf = (chunk: ShareFileChunk) =>
    chunk.parcel ? openParcel(chunk.parcel, there.get(chunk.parcel.id)!)! : new Uint8Array(Buffer.from(chunk.data, "base64"))
  /** Файл целиком, как его собирает зритель. */
  const read = async (bytes: Uint8Array, parcel = true) => {
    const got: ShareFileChunk[] = []
    for (let from: number | null = 0; from !== null; ) {
      const chunk: ShareFileChunk = (await files.chunk("k", { from, ...(parcel ? { parcels: true as const } : {}) }, load(bytes)))!
      if (!chunk.wait) got.push(chunk)
      from = chunk.next
    }
    return { got, whole: Buffer.concat(got.map(bytesOf)) }
  }
  return { there, state, files, load, read }
}

describe("a shared link's files", () => {
  test("a viewer that takes parcels gets the file past the relay, whole; the next one — the same parcels", async () => {
    const r = rig()
    const bytes = new Uint8Array(randomBytes(1000 * KB))
    const first = await r.read(bytes)
    expect(first.whole.equals(bytes)).toBe(true)
    expect(first.got.map((c) => [c.from, c.data, c.parcel !== undefined, c.parcel?.wait])).toEqual([
      [0, "", true, undefined],
      [384 * KB, "", true, undefined],
      [768 * KB, "", true, undefined],
    ])
    expect((await r.read(bytes)).whole.equals(bytes)).toBe(true)
    expect([r.state.parcels, r.state.loads]).toEqual([3, 1])
  })

  test("an older viewer gets it as before; a small file goes in the answer itself and is not kept", async () => {
    const r = rig()
    const bytes = new Uint8Array(randomBytes(200 * KB))
    const old = await r.read(bytes, false)
    expect(old.got.map((c) => [c.from, c.next])).toEqual([[0, 96 * KB], [96 * KB, 192 * KB], [192 * KB, null]])
    expect(old.whole.equals(bytes)).toBe(true)
    const small = rig()
    const light = new Uint8Array(randomBytes(20 * KB))
    for (const _ of [1, 2]) expect((await small.read(light)).whole.equals(light)).toBe(true)
    expect([small.state.parcels, small.state.loads]).toEqual([0, 2])
  })

  test("a gateway that does not take them: the file still comes whole, through the relay", async () => {
    const r = rig()
    r.state.up = false
    const bytes = new Uint8Array(randomBytes(900 * KB))
    const { got, whole } = await r.read(bytes)
    expect(whole.equals(bytes)).toBe(true)
    expect(got.some((c) => c.parcel)).toBe(false)
  })

  test("a parcel long on its way is answered «not yet» instead of keeping the viewer past its patience", async () => {
    const r = rig({ waitMs: 10 })
    r.state.slowMs = 40
    const bytes = new Uint8Array(randomBytes(300 * KB))
    expect(await r.files.chunk("k", { from: 0, parcels: true }, r.load(bytes))).toMatchObject({ from: 0, next: 0, data: "", wait: true })
    expect((await r.read(bytes)).whole.equals(bytes)).toBe(true)
    expect(r.state.parcels).toBe(1)
  })

  test("once nobody asks for the file its parcels leave the gateway", async () => {
    const r = rig({ heldMs: 30 })
    await r.read(new Uint8Array(randomBytes(500 * KB)))
    expect(r.there.size).toBe(2)
    await settle(60)
    expect(r.there.size).toBe(0)
  })

  test("a file that is not there is not remembered as missing; one that failed to be read is read again", async () => {
    const r = rig()
    expect(await r.files.chunk("k", { from: 0 }, async () => null)).toBeNull()
    await expect(r.files.chunk("k", { from: 0 }, () => Promise.reject(new Error("disk")))).rejects.toThrow("disk")
    const bytes = new Uint8Array(randomBytes(10))
    expect((await r.read(bytes)).whole.equals(bytes)).toBe(true)
  })
})

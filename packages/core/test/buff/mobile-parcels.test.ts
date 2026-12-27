// #1212: files of a paired computer. The project's folder is a real temporary one; the gateway is a
// map the machine gives parcels to and takes them from.
import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { PARCEL_BYTES, type DeviceRecord, type Parcels } from "@buff/mobile-protocol"
import * as Photon from "@silvia-odwyer/photon-node"
import { mobileApi, type Call } from "../../src/buff/mobile/api"
import { smallPicture } from "../../src/buff/mobile/api-storage"
import { parcelIo } from "../../src/buff/mobile/parcel-io"

const record: DeviceRecord = { peer: "m", device: "phone", dh: "x", display: "Phone", pairId: "P1", created: 1, login: "owner", org: null }
const RELAY_PART = 93 * 1024

async function rig(options: { gives?: boolean; parcels?: boolean; message?: unknown; history?: unknown[] } = {}) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "mobile-parcels-")))
  const kept = new Map<string, Uint8Array>()
  const parcels: Parcels = {
    ready: () => options.gives !== false,
    give: async (bytes) => {
      if (options.gives === false) return null
      const id = `p${kept.size + 1}`
      kept.set(id, bytes)
      return { id, key: "k" }
    },
    take: async (ref) => kept.get((ref as { id: string }).id) ?? null,
  }
  const prompts: { files?: { uri: string }[] }[] = []
  const call: Call = async (method, route, o) => {
    if (route === "/api/session/s1") return { data: { id: "s1", location: { directory: folder } } }
    if (route === "/api/session/s1/message") return { data: options.history ?? [] }
    if (route === "/api/session/s1/message/m1") return { data: options.message }
    if (route === "/api/location") return { project: { id: "home" } }
    if (method === "POST" && route.endsWith("/prompt")) {
      prompts.push(o?.body as { files?: { uri: string }[] })
      return { data: { id: "m2", type: "user", payload: options.message } }
    }
    return { data: {} }
  }
  const limits = { uploadMaxBytes: 4 * 1024 * 1024, memoryMaxChars: 1, mcpServersMax: 1, importMaxBytes: 1 }
  const api = mobileApi(call, undefined, {
    machine: { home: "/home/x", cloud: false, limits },
    ...(options.parcels === false ? {} : { parcels }),
  })
  const run = (op: string, args: Record<string, unknown> = {}) =>
    api.run(record, op, { lang: "en", session: "s1", ...args }) as Promise<Record<string, any>>
  return { folder, kept, prompts, run }
}
const bytesOf = (size: number) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 7) & 255))

describe("a file of the project by parts", () => {
  test("a part over the relay fills one frame and begins where asked", async () => {
    const r = await rig()
    const file = bytesOf(RELAY_PART + 10)
    await writeFile(path.join(r.folder, "a.bin"), file)
    const first = await r.run("files.read", { path: "a.bin", raw: true })
    expect(first).toMatchObject({ path: "a.bin", mime: "application/octet-stream", size: file.length, from: 0, next: RELAY_PART })
    expect(JSON.stringify(first).length).toBeLessThan(128 * 1024)
    const last = await r.run("files.read", { path: "a.bin", raw: true, from: first.next })
    expect(Buffer.concat([first, last].map((p) => Buffer.from(p.base64, "base64")))).toEqual(file)
    expect(last.next).toBeUndefined()
  })

  test("asked as a parcel it goes past the relay, larger; what one relay part holds does not", async () => {
    const r = await rig()
    const file = bytesOf(PARCEL_BYTES + 100)
    await writeFile(path.join(r.folder, "a.bin"), file)
    const first = await r.run("files.read", { path: "a.bin", raw: true, via: "parcel" })
    expect(first).toMatchObject({ parcel: { id: "p1", key: "k" }, next: PARCEL_BYTES, size: file.length })
    expect(first.base64).toBeUndefined()
    expect(Buffer.from(r.kept.get("p1")!)).toEqual(file.subarray(0, PARCEL_BYTES))
    const last = await r.run("files.read", { path: "a.bin", raw: true, via: "parcel", from: first.next })
    expect(Buffer.from(last.base64, "base64")).toEqual(file.subarray(PARCEL_BYTES))
  })

  test("the gateway does not take it, or there is none: the relay's part", async () => {
    for (const options of [{ gives: false }, { parcels: false }]) {
      const r = await rig(options)
      await writeFile(path.join(r.folder, "a.bin"), bytesOf(PARCEL_BYTES))
      const got = await r.run("files.read", { path: "a.bin", raw: true, via: "parcel" })
      expect(got.next).toBe(RELAY_PART)
      expect(got.parcel).toBeUndefined()
    }
  })

  test("nothing outside the folder is read — by dots, by an absolute path, by a link; a folder is no file", async () => {
    const r = await rig()
    await symlink("/etc/hostname", path.join(r.folder, "link"))
    await mkdir(path.join(r.folder, "sub"))
    for (const given of ["../x", "/etc/hostname", "link", "sub", "none"])
      await expect(r.run("files.read", { path: given })).rejects.toThrow(/Only inside the project|No such file/)
  })

  test("types are the ones the window knows: a picture of any kind, a source as text", async () => {
    const r = await rig()
    await writeFile(path.join(r.folder, "a.avif"), "x")
    await writeFile(path.join(r.folder, "a.py"), "print(1)")
    expect((await r.run("files.read", { path: "a.avif" })).mime).toBe("image/avif")
    expect((await r.run("files.read", { path: "a.py" })).text).toBe("print(1)")
  })
})

describe("an attachment's chunks", () => {
  test("come as parcels, in any order, and make the same prompt", async () => {
    const r = await rig()
    r.kept.set("one", Buffer.from("abc")).set("two", Buffer.from("de"))
    const chunk = { id: "u", of: 2, name: "a.txt", mime: "text/plain" }
    await r.run("attachment_upload", { ...chunk, seq: 1, parcel: { id: "two", key: "k" } })
    await r.run("attachment_upload", { ...chunk, seq: 0, parcel: { id: "one", key: "k" } })
    await r.run("session.prompt", { text: "look", attachments: [{ upload_id: "u" }] })
    expect(r.prompts[0]!.files![0]!.uri).toBe(`data:text/plain;base64,${Buffer.from("abcde").toString("base64")}`)
    expect((await r.run("machine.info")).parcels).toBe(true)
  })

  test("one that did not come is refused, so the phone sends it over the relay", async () => {
    const r = await rig()
    const chunk = { id: "u", seq: 0, of: 1, name: "a", mime: "m", parcel: { id: "gone", key: "k" } }
    await expect(r.run("attachment_upload", chunk)).rejects.toThrow(/could not be transferred/)
    expect((await (await rig({ parcels: false })).run("machine.info")).parcels).toBeUndefined()
  })
})

describe("files of a message", () => {
  const large = (() => {
    const image = new Photon.PhotonImage(new Uint8Array(1200 * 900 * 4).fill(120), 1200, 900)
    return Buffer.from(image.get_bytes()).toString("base64")
  })()
  const message = {
    id: "m1",
    type: "user",
    text: "look",
    files: [
      { mime: "image/png", name: "photo.png", data: large },
      { mime: "application/pdf", name: "a.pdf", data: Buffer.from("PDFDATA").toString("base64") },
      { mime: "text/plain", name: "paste", data: "YQ==", mention: { text: "[Text 1]", start: 0, end: 8 } },
      { mime: "image/heic", name: "b.heic", data: Buffer.from("not decodable").toString("base64") },
    ],
  }

  test("small: pictures made small, documents by their size, pasted text and what cannot be made small as is", async () => {
    const r = await rig({ message })
    const [photo, pdf, paste, heic] = (await r.run("session.message", { message: "m1", small: true })).message.files
    expect(photo.size).toBe(Buffer.from(large, "base64").length)
    const made = Photon.PhotonImage.new_from_byteslice(Buffer.from(photo.data, "base64"))
    expect([made.get_width(), made.get_height()]).toEqual([480, 360])
    expect(pdf).toEqual({ mime: "application/pdf", name: "a.pdf", size: 7, withheld: true })
    expect(paste).toEqual(message.files[2])
    expect(heic).toEqual(message.files[3])
    // Not asked small — whole, as ever.
    expect((await r.run("session.message", { message: "m1" })).message.files).toEqual(message.files)
  })

  test("a message sent or sent again does not bring its files back in the answer", async () => {
    const r = await rig({ message })
    const answers = [
      await r.run("session.prompt", { text: "look" }),
      await r.run("session.retry", { message: "m1" }),
    ]
    for (const { data } of answers) {
      expect([data.id, data.payload.text]).toEqual(["m2", "look"])
      expect(data.payload.files.map((f: { data?: string; size: number }) => [f.data, f.size])[1]).toEqual([undefined, 7])
      expect(JSON.stringify(data).length).toBeLessThan(1000)
    }
  })

  test("one file is read by parts like any other; one that is not there is refused", async () => {
    const r = await rig({ message })
    const got = await r.run("message.file", { message: "m1", index: 1, raw: true })
    expect(got).toMatchObject({ path: "a.pdf", mime: "application/pdf", size: 7, base64: message.files[1]!.data })
    await expect(r.run("message.file", { message: "m1", index: 9, raw: true })).rejects.toThrow(/No such file/)
  })
})

test("pictures asked for at once are made one by one, and other commands get in between", async () => {
  const image = new Photon.PhotonImage(new Uint8Array(500 * 400 * 4).fill(90), 500, 400)
  const data = Buffer.from(image.get_bytes()).toString("base64")
  const order: string[] = []
  const made = [1, 2, 3].map((n) =>
    smallPicture(`between-${n}`, { name: "a.png", mime: "image/png" }, async () => {
      order.push(`picture ${n}`)
      // A command that came while this picture is being made.
      setImmediate(() => order.push(`command ${n}`))
      return data
    }),
  )
  expect((await Promise.all(made)).every((picture) => picture?.base64)).toBe(true)
  expect(order.slice(0, 5)).toEqual(["picture 1", "command 1", "picture 2", "command 2", "picture 3"])
})

test("the computer's calls to the gateway: its token, the bytes as they are, the answer's status", async () => {
  const seen: { method: string; url: string; token: string | null; body: string }[] = []
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      seen.push({ method: req.method, url: new URL(req.url).pathname, token: req.headers.get("authorization"), body: await req.text() })
      return new Response("sealed", { status: req.method === "DELETE" ? 404 : 200 })
    },
  })
  try {
    const io = parcelIo()
    const going = new AbortController().signal
    const url = `${server.url.origin}/files/x`
    expect(await io.put(`${url}/0`, "t", Buffer.from("abc"), going)).toEqual({ status: 200 })
    expect(await io.post(`${url}/done`, "t", { pieces: 1 }, going)).toEqual({ status: 200 })
    expect(Buffer.from((await io.get(url, "t", going)).bytes).toString()).toBe("sealed")
    expect(await io.del(url, "t")).toEqual({ status: 404 })
    // #1293: a call given up on is cut, not left to hold the uplink.
    await expect(io.put(`${url}/0`, "t", Buffer.from("x"), AbortSignal.abort())).rejects.toThrow()
    expect(seen.map((s) => `${s.method} ${s.url} ${s.token} ${s.body}`)).toEqual([
      "PUT /files/x/0 Bearer t abc",
      'POST /files/x/done Bearer t {"pieces":1}',
      "GET /files/x Bearer t ",
      "DELETE /files/x Bearer t ",
    ])
  } finally {
    await server.stop(true)
  }
})

describe("a large reply past the relay (#1210)", () => {
  const long = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: `m${i}`, type: "user", text: "письмо ".repeat(30), time: { created: i } }))

  test("history goes in as many parcels as it takes and reads back whole", async () => {
    const r = await rig({ history: long(4000) })
    const plain = await r.run("session.messages")
    const got = await r.run("session.messages", { via: "parcel" })
    expect(Object.keys(got).sort()).toEqual(["ok", "reply_parcels"])
    expect(got.reply_parcels.length).toBeGreaterThan(1)
    const parts = got.reply_parcels.map((ref: { id: string }) => r.kept.get(ref.id)!)
    expect(parts.every((part: Uint8Array) => part.length <= PARCEL_BYTES)).toBe(true)
    expect(JSON.parse(Buffer.concat(parts).toString())).toEqual(plain)
  })

  test("a small reply, an unasked one and one the gateway did not take come as they are", async () => {
    // About 100 KB: over the relay it is quicker than three HTTP calls.
    const small = await rig({ history: long(200) })
    expect((await small.run("session.messages", { via: "parcel" })).data).toHaveLength(200)
    const unasked = await rig({ history: long(1000) })
    expect((await unasked.run("session.messages")).data).toHaveLength(1000)
    const down = await rig({ history: long(1000), gives: false })
    expect((await down.run("session.messages", { via: "parcel" })).data).toHaveLength(1000)
    const old = await rig({ history: long(1000), parcels: false })
    expect((await old.run("session.messages", { via: "parcel" })).data).toHaveLength(1000)
  })
})

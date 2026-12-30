// #1212: files of a paired computer. The project's folder is a real temporary one; the gateway is a
// map the machine gives parcels to and takes them from.
import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, readFile, realpath, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { PARCEL_BYTES, type DeviceRecord, type Parcels } from "@buff/mobile-protocol"
import * as Photon from "@silvia-odwyer/photon-node"
import { mobileApi, type Call } from "../../src/buff/mobile/api"
import { smallPicture } from "../../src/buff/mobile/api-storage"
import type { History } from "../../src/buff/mobile/history"
import { parcelIo } from "../../src/buff/mobile/parcel-io"

const record: DeviceRecord = { peer: "m", device: "phone", dh: "x", display: "Phone", pairId: "P1", created: 1, login: "owner", org: null }
const RELAY_PART = 93 * 1024

async function rig(options: { gives?: boolean; arrives?: Promise<boolean>; parcels?: boolean; message?: unknown; history?: unknown[]; historyOf?: History; limit?: number; uploads?: boolean } = {}) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "mobile-parcels-")))
  const kept = new Map<string, Uint8Array>()
  const parcels: Parcels = {
    ready: () => options.gives !== false,
    renew: () => undefined,
    moving: () => false,
    drop: () => undefined,
    give: async (bytes) => {
      if (options.gives === false) return null
      const id = `p${kept.size + 1}`
      kept.set(id, bytes)
      return { id, key: "k" }
    },
    offer: async (bytes) => {
      if (options.gives === false) return null
      const id = `p${kept.size + 1}`
      kept.set(id, bytes)
      return { ref: { id, key: "k", wait: true }, given: options.arrives ?? Promise.resolve(true) }
    },
    take: async (ref) => kept.get((ref as { id: string }).id) ?? null,
  }
  const prompts: { text?: string; metadata?: Record<string, any>; files?: { uri: string }[] }[] = []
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
  const uploads = path.join(folder, "uploads")
  const limits = { uploadMaxBytes: options.limit ?? 4 * 1024 * 1024, memoryMaxChars: 1, mcpServersMax: 1, importMaxBytes: 1 }
  const api = mobileApi(call, undefined, {
    machine: { home: "/home/x", cloud: false, limits },
    ...(options.parcels === false ? {} : { parcels }),
    ...(options.uploads ? { uploads } : {}),
    ...(options.historyOf ? { history: options.historyOf } : {}),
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

  test("to a phone whose channel packs, what is left of a file comes in one reply when it is not much (#1296)", async () => {
    const r = await rig()
    const file = bytesOf(PARCEL_BYTES + 300 * 1024)
    await writeFile(path.join(r.folder, "a.bin"), file)
    const asked = { path: "a.bin", raw: true, via: "parcel", z: true }
    const first = await r.run("files.read", asked)
    expect(first.parcel).toBeDefined()
    const last = await r.run("files.read", { ...asked, from: first.next })
    expect(Buffer.from(last.base64, "base64")).toEqual(file.subarray(PARCEL_BYTES))
    // An older phone's channel spells it in text twice over: a parcel, as before.
    expect((await r.run("files.read", { ...asked, z: undefined, from: first.next })).parcel).toBeDefined()
  })

  test("a parcel is named before it is there, and whether it will be is answered (#1296)", async () => {
    let arrive = (_: boolean): void => undefined
    const r = await rig({ arrives: new Promise((done) => (arrive = done)) })
    await writeFile(path.join(r.folder, "a.bin"), bytesOf(PARCEL_BYTES * 2))
    const part = await r.run("files.read", { path: "a.bin", raw: true, via: "parcel", z: true, early: true })
    expect(part).toMatchObject({ parcel: { id: "p1", wait: true }, next: PARCEL_BYTES })
    const word = r.run("parcel.given", { id: "p1" })
    arrive(false)
    expect((await word).given).toBe(false)
    expect((await r.run("parcel.given", { id: "unknown" })).given).toBe(false)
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

  test("started again in parts of another size, the file is the one set that is whole (#1296)", async () => {
    const r = await rig()
    const b64 = (text: string) => Buffer.from(text).toString("base64")
    const file = { id: "u", name: "a.txt", mime: "text/plain" }
    await r.run("attachment_upload", { ...file, seq: 0, of: 2, data: b64("abc") })
    for (const [seq, part] of ["ab", "cd", "e"].entries())
      await r.run("attachment_upload", { ...file, seq, of: 3, data: Buffer.from(part).toString("base64").replace(/=+$/, "") })
    await r.run("attachment_upload", { ...file, seq: 0, of: 2, data: b64("abc") })
    await r.run("session.prompt", { text: "look", attachments: [{ upload_id: "u" }] })
    expect(r.prompts).toHaveLength(1)
    await expect(r.run("session.prompt", { text: "again", attachments: [{ upload_id: "u" }] })).rejects.toThrow(/did not upload/)
  })

  test("one that did not come is refused, so the phone sends it over the relay", async () => {
    const r = await rig()
    const chunk = { id: "u", seq: 0, of: 1, name: "a", mime: "m", parcel: { id: "gone", key: "k" } }
    await expect(r.run("attachment_upload", chunk)).rejects.toThrow(/could not be transferred/)
    expect((await (await rig({ parcels: false })).run("machine.info")).parcels).toBeUndefined()
  })
})

// #1303: a person's own computer has no limit; what is larger than a message's attachment goes to its disk.
describe("a file larger than an attachment", () => {
  const MB = 1024 * 1024
  const file = Buffer.alloc(24 * MB + 5, "buff!")
  const send = async (r: Awaited<ReturnType<typeof rig>>, order: (seqs: number[]) => number[] = (x) => x) => {
    const of = Math.ceil(file.length / PARCEL_BYTES)
    for (const seq of order(Array.from({ length: of }, (_, i) => i))) {
      const part = file.subarray(seq * PARCEL_BYTES, (seq + 1) * PARCEL_BYTES)
      r.kept.set(`x${seq}`, part)
      await r.run("attachment_upload", { id: "big", seq, of, name: "../мой  фильм.mov", mime: "video/quicktime", parcel: { id: `x${seq}`, key: "k" } })
    }
  }

  test("lies on the disk whole, and the model gets its path", async () => {
    const r = await rig({ limit: 0, uploads: true })
    await send(r, (seqs) => seqs.toReversed())
    await r.run("session.prompt", { text: "look at [File 1]", attachments: [{ upload_id: "big", mark: "[File 1]" }] })
    const [sent] = r.prompts
    const [named] = sent!.metadata!.attachments
    expect(named).toMatchObject({ name: "../мой  фильм.mov", mime: "video/quicktime", size: file.length, mark: "[File 1]" })
    expect(path.basename(named.path)).toBe("мой_фильм.mov")
    expect(named.path.startsWith(path.join(r.folder, "uploads") + path.sep)).toBe(true)
    expect(sent!.text).toBe(`look at [File 1]\n[File 1] Attached file: \`${named.path}\``)
    expect(sent!.metadata!.displayText).toBe("look at [File 1]")
    expect(sent!.files).toBeUndefined()
    expect((await readFile(named.path)).equals(file)).toBe(true)
    // Its parts are gone: only the file is left.
    await Bun.sleep(50)
    expect(await readdir(path.join(r.folder, "uploads"))).toHaveLength(1)
  })

  test("in the chat it is a file among the others, read by parts from its place", async () => {
    const at = path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-big-")), "a.mov")
    await writeFile(at, file)
    const message = {
      id: "m1",
      type: "user",
      text: `look\nAttached file: \`${at}\``,
      files: [{ mime: "application/pdf", name: "a.pdf", data: Buffer.from("PDFDATA").toString("base64") }],
      metadata: { displayText: "look", attachments: [{ name: "a.mov", mime: "video/quicktime", path: at, size: file.length }] },
    }
    const r = await rig({ message, history: [message] })
    const shown = [
      { mime: "application/pdf", name: "a.pdf", size: 7, withheld: true },
      { mime: "video/quicktime", name: "a.mov", size: file.length, withheld: true },
    ]
    expect((await r.run("session.messages")).data[0]).toMatchObject({ text: "look", files: shown })
    expect((await r.run("session.message", { message: "m1", small: true })).message).toMatchObject({ text: "look", files: shown })
    const last = await r.run("message.file", { message: "m1", index: 1, raw: true, from: file.length - 5 })
    expect(last).toMatchObject({ path: "a.mov", size: file.length })
    expect(Buffer.from(last.base64, "base64")).toEqual(file.subarray(-5))
    const pdf = await r.run("message.file", { message: "m1", index: 0, raw: true })
    expect(Buffer.from(pdf.base64, "base64").toString()).toBe("PDFDATA")
  })

  test("a file alone, without words, is a message too; one the size of an attachment goes inside as before", async () => {
    const r = await rig({ limit: 0, uploads: true })
    await send(r)
    await r.run("session.prompt", { text: "", attachments: [{ upload_id: "big" }] })
    expect(r.prompts[0]!.text).toMatch(/^Attached file: `.+\.mov`$/)
    await r.run("attachment_upload", { id: "s", seq: 0, of: 1, name: "a.txt", mime: "text/plain", data: "YQ==" })
    await r.run("session.prompt", { text: "x", attachments: [{ upload_id: "s" }] })
    expect(r.prompts[1]).toMatchObject({ text: "x", files: [{ uri: "data:text/plain;base64,YQ==" }] })
    expect(r.prompts[1]!.metadata!.attachments).toBeUndefined()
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

  test("a large picture that cannot be made small is a card by its size, not megabytes in the feed (#1296)", async () => {
    const scan = { mime: "image/tiff", name: "scan.tiff", data: Buffer.alloc(600 * 1024, 1).toString("base64") }
    const r = await rig({ message: { id: "m1", type: "user", text: "", files: [...message.files, scan] } })
    const { files } = (await r.run("session.message", { message: "m1", small: true })).message
    expect(files.at(-1)).toEqual({ mime: "image/tiff", name: "scan.tiff", size: 600 * 1024, withheld: true })
  })

  test("a file read by parts is taken out of its message once; a failed reading is not kept (#1296)", async () => {
    const file = bytesOf(RELAY_PART * 2 + 5)
    const whole = { id: "m1", type: "user", files: [{ mime: "model/step", name: "a.step", data: file.toString("base64") }] }
    let reads = 0
    const history = {
      page: async () => ({ data: [], cursor: {} }),
      whole: async () => [],
      message: async () => {
        if (++reads === 1) throw new Error("the database is busy")
        return whole
      },
    }
    const r = await rig({ historyOf: history })
    const read = (from: number) => r.run("message.file", { message: "m1", index: 0, raw: true, from })
    await expect(read(0)).rejects.toThrow(/busy/)
    const parts: Buffer[] = []
    for (let from: number | undefined = 0; from !== undefined; ) {
      const part = await read(from)
      parts.push(Buffer.from(part.base64, "base64"))
      from = part.next
    }
    expect(Buffer.concat(parts)).toEqual(file)
    expect([parts.length, reads]).toEqual([3, 2])
  })

  test("for the screen a heavy picture is a light copy, a light one is itself, the rest is as ever (#1296)", async () => {
    const dots = new Uint8Array(900 * 700 * 4).map((_, i) => (i % 4 === 3 ? 255 : (Math.imul(i, 2654435761) >>> 24) & 255))
    const heavy = Buffer.from(new Photon.PhotonImage(dots, 900, 700).get_bytes())
    expect(heavy.length).toBeGreaterThan(512 * 1024)
    const files = [
      { mime: "image/png", name: "render.png", data: heavy.toString("base64") },
      { mime: "image/png", name: "small.png", data: large },
      { mime: "image/svg+xml", name: "plan.svg", data: Buffer.from(`<svg>${" ".repeat(600 * 1024)}</svg>`).toString("base64") },
      { mime: "model/step", name: "a.step", data: Buffer.alloc(600 * 1024, 65).toString("base64") },
    ]
    const r = await rig({ message: { id: "m1", type: "user", text: "", files } })
    for (const [i, file] of files.entries()) await writeFile(path.join(r.folder, file.name), Buffer.from(files[i]!.data, "base64"))
    for (const read of [
      (n: number) => r.run("files.read", { path: files[n]!.name, screen: true, via: "parcel", z: true }),
      (n: number) => r.run("message.file", { message: "m1", index: n, screen: true, via: "parcel", z: true }),
    ]) {
      const copy = await read(0)
      expect(copy).toMatchObject({ mime: "image/jpeg", size: heavy.length, screen: true })
      expect(copy.next).toBeUndefined()
      const image = Photon.PhotonImage.new_from_byteslice(Buffer.from(copy.base64, "base64"))
      expect([image.get_width(), image.get_height()]).toEqual([900, 700])
      const itself = await read(1)
      expect([itself.screen, itself.next, itself.base64]).toEqual([undefined, undefined, large])
      for (const n of [2, 3]) expect((await read(n)).screen).toBeUndefined()
    }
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
    let heard = 0
    expect(Buffer.from((await io.get(url, "t", going, () => heard++, false)).bytes).toString()).toBe("sealed")
    expect(heard).toBeGreaterThan(0)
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

test("after a failure, and when asked again, no connection kept from earlier is trusted; the new one is kept (#1296)", async () => {
  const over: [boolean | undefined, number | undefined][] = []
  let down = false
  const io = parcelIo((async (_url: string, init: RequestInit & { tls?: { sessionTimeout?: number } }) => {
    over.push([init.keepalive, init.tls?.sessionTimeout])
    if (down) throw new Error("network")
    return new Response("sealed")
  }) as unknown as typeof fetch)
  const get = (again: boolean) => io.get("http://gateway/files/x", "t", new AbortController().signal, () => undefined, again)
  await get(false)
  await get(true)
  down = true
  // Cut together, they are one failure.
  expect((await Promise.allSettled([get(false), get(false)])).map((r) => r.status)).toEqual(["rejected", "rejected"])
  down = false
  await get(false)
  io.renew?.("http://gateway")
  await get(false)
  expect(over).toEqual([[undefined, undefined], [false, undefined], [undefined, undefined], [undefined, undefined], [undefined, 301], [undefined, 302]])
  // A refusal's own words are not the file's bytes: nothing of it has come.
  let heard = 0
  const gone = parcelIo((async () => new Response('{"error":"not_found"}', { status: 404 })) as unknown as typeof fetch)
  expect((await gone.get("http://gateway/files/x", "t", new AbortController().signal, () => heard++, false)).status).toBe(404)
  expect(heard).toBe(0)
})

/** Ключ и сертификат на один запуск: в репозитории их нет. */
async function selfSigned() {
  const { $ } = await import("bun")
  const out = await $`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout - -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost`.quiet().text()
  const part = (name: string) => out.match(new RegExp(`-----BEGIN ${name}-----[^]*?-----END ${name}-----`))![0]
  return { privateKey: part("PRIVATE KEY"), certificate: part("CERTIFICATE") }
}

test.skipIf(!Bun.which("openssl"))("Bun keeps connections apart by the TLS session term: what `parcelIo` renews them by (#1296)", async () => {
  const { privateKey, certificate } = await selfSigned()
  const ports: number[] = []
  const server = Bun.serve({
    port: 0,
    tls: { key: privateKey, cert: certificate },
    fetch: (req, own) => (ports.push(own.requestIP(req)!.port), new Response("ok")),
  })
  const io = parcelIo(((url: string, init: RequestInit & { tls?: object }) =>
    fetch(url, { ...init, tls: { ...init.tls, ca: certificate } })) as unknown as typeof fetch)
  const put = () => io.put(`https://localhost:${server.port}/files/x/0`, "t", Buffer.from("x"), new AbortController().signal)
  try {
    await put()
    await put()
    io.renew?.("")
    await put()
    await put()
    expect([ports[1] === ports[0], ports[2] === ports[1], ports[3] === ports[2]]).toEqual([true, false, true])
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

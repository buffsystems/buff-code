// #1080: files of a person past the message channel — a cloud machine takes attachments from the
// installation's file gateway and hands files and large replies to it through the worker's door.
// The door is a fake that does what the worker does: lays a gateway file at a path, keeps what it
// was handed. The disk is a real temporary home.
import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"
import { filesDoorOf, type FilesDoor } from "../../src/buff/mobile/files-door"
import { phoneRefusal } from "../../src/buff/mobile/refusal"

const record: DeviceRecord = { peer: "m", device: "web", dh: "x", display: "Browser", pairId: "P1", created: 1, login: "owner", org: null }
const ID = "A".repeat(22)
const TOKEN = "person-token"

async function rig(options: { door?: boolean; uploadMaxBytes?: number; messages?: unknown[] } = {}) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "mobile-door-")))
  const uploads = path.join(home, ".uploads")
  await mkdir(path.join(home, "chats", "c1"), { recursive: true })
  await writeFile(path.join(home, "chats", "c1", "report.pdf"), "PDFDATA")
  const gateway = new Map<string, Buffer>([[ID, Buffer.from("hello file")]])
  const given: { path: string; name?: string; type?: string; token: string }[] = []
  const door: FilesDoor = {
    uploads,
    take: async (token, id, to, max) => {
      if (token !== TOKEN) throw phoneRefusal("The file access has expired — try again")
      const bytes = gateway.get(id)
      if (!bytes) throw phoneRefusal("No such file")
      if (bytes.length > max) throw phoneRefusal("The file is larger than {n} MB", { n: Math.floor(max / 1024 / 1024) })
      await mkdir(path.dirname(to), { recursive: true })
      await writeFile(to, bytes)
      return bytes.length
    },
    give: async (token, from, meta) => {
      given.push({ path: from, ...meta, token })
      const bytes = await readFile(from)
      gateway.set(`given-${given.length}`, bytes)
      return { id: `given-${given.length}`, size: bytes.length }
    },
    put: async (token, bytes, name) => {
      given.push({ path: `<reply ${name}>`, token })
      gateway.set(`reply-${given.length}`, Buffer.from(bytes))
      return { id: `reply-${given.length}`, size: bytes.length }
    },
  }
  const prompts: { path: string; body: any }[] = []
  const call: Call = async (method, route, o) => {
    if (route === "/api/location") return { directory: home, project: { id: "home", directory: home, canonical: home } }
    if (route === "/api/session/s1") return { data: { id: "s1", location: { directory: path.join(home, "chats", "c1") } } }
    if (route === "/api/session/active") return { data: {} }
    if (method === "POST" && route.endsWith("/prompt")) prompts.push({ path: route, body: o?.body })
    if (method === "GET" && route === "/api/session/s1/message") return { data: options.messages ?? [] }
    return { data: {} }
  }
  const limits = { uploadMaxBytes: options.uploadMaxBytes ?? 1000, memoryMaxChars: 500, mcpServersMax: 3, importMaxBytes: 1000 }
  const api = mobileApi(call, undefined, { machine: { home, cloud: true, limits }, ...(options.door === false ? {} : { door }) })
  const run = (op: string, args: Record<string, unknown> = {}) =>
    api.run(record, op, { lang: "en", ...args }) as Promise<Record<string, unknown>>
  return { home, uploads, gateway, given, prompts, run }
}

describe("files past the channel (#1080)", () => {
  test("a message's attachment comes from the gateway: the same prompt as a part-uploaded one, nothing left behind", async () => {
    const r = await rig()
    await r.run("session.prompt", {
      session: "s1",
      text: "look",
      files_token: TOKEN,
      attachments: [{ file_id: ID, name: "a.txt", mime: "text/plain" }],
    })
    expect(r.prompts[0]!.body.files).toEqual([
      { uri: `data:text/plain;base64,${Buffer.from("hello file").toString("base64")}`, name: "a.txt" },
    ])
    expect(await readdir(r.uploads)).toEqual([])
  })

  test("an attachment over the machine's limit, an unknown one, a wrong name and a missing token are refused", async () => {
    const r = await rig({ uploadMaxBytes: 4 })
    const send = (extra: Record<string, unknown>) =>
      r.run("session.prompt", { session: "s1", files_token: TOKEN, attachments: [{ file_id: ID }], ...extra })
    await expect(send({})).rejects.toThrow("The file is larger than 0 MB")
    expect(await readdir(r.uploads).catch(() => [])).toEqual([])
    await expect(send({ attachments: [{ file_id: "B".repeat(22) }] })).rejects.toThrow("No such file")
    await expect(send({ attachments: [{ file_id: "../../etc" }] })).rejects.toThrow(/did not upload completely/)
    await expect(send({ files_token: undefined })).rejects.toThrow(/access has expired/)
    expect(r.prompts).toEqual([])
  })

  test("a machine without the door refuses a gateway attachment and reads files the old way", async () => {
    const r = await rig({ door: false })
    await expect(
      r.run("session.prompt", { session: "s1", files_token: TOKEN, attachments: [{ file_id: ID }] }),
    ).rejects.toThrow(/did not upload completely/)
    const read = await r.run("storage.read", { path: "chats/c1/report.pdf", via: "gateway", files_token: TOKEN, raw: true })
    expect(read.base64).toBe(Buffer.from("PDFDATA").toString("base64"))
    expect((await r.run("machine.info")).files).toBeUndefined()
  })

  test("machine.info says the machine moves files through the gateway", async () => {
    expect((await (await rig()).run("machine.info")).files).toBe(true)
  })

  test("a file is laid into the storage straight from the gateway", async () => {
    const r = await rig()
    expect(await r.run("storage.write", { path: "docs/in.txt", file_id: ID, files_token: TOKEN })).toEqual({ ok: true })
    expect(await readFile(path.join(r.home, "docs", "in.txt"), "utf8")).toBe("hello file")
    await expect(r.run("storage.write", { path: "../out.txt", file_id: ID, files_token: TOKEN })).rejects.toThrow()
    await expect(r.run("storage.write", { path: "docs/x", file_id: "bad", files_token: TOKEN })).rejects.toThrow()
    // The machine's own upload limit, as the operator set it, holds on this path too.
    const tight = await rig({ uploadMaxBytes: 4 })
    await expect(tight.run("storage.write", { path: "docs/big", file_id: ID, files_token: TOKEN })).rejects.toThrow(/larger than/)
  })

  test("a file is read through the gateway when asked: the reply names it there, without the content", async () => {
    const r = await rig()
    const args = { via: "gateway", files_token: TOKEN }
    expect(await r.run("storage.read", { path: "chats/c1/report.pdf", ...args })).toEqual({
      ok: true,
      path: "chats/c1/report.pdf",
      mime: "application/pdf",
      size: 7,
      file_id: "given-1",
      text: false,
    })
    // A text file asked not raw would have come as text: the reply says so; asked raw — bytes.
    await writeFile(path.join(r.home, "chats", "c1", "notes.md"), "# заметки")
    expect((await r.run("storage.read", { path: "chats/c1/notes.md", ...args })).text).toBe(true)
    expect((await r.run("storage.read", { path: "chats/c1/notes.md", raw: true, ...args })).text).toBe(false)
    r.given.splice(1)
    expect(await r.run("files.read", { session: "s1", path: "report.pdf", ...args })).toMatchObject({
      path: "report.pdf",
      file_id: "given-2",
    })
    const whole = path.join(r.home, "chats", "c1", "report.pdf")
    expect(await r.run("files.read", { session: "s1", path: whole, ...args })).toMatchObject({ path: whole, file_id: "given-3" })
    expect(r.given.map((g) => g.path)).toEqual([whole, whole, whole])
    expect(r.given[0]).toMatchObject({ name: "report.pdf", type: "application/pdf", token: TOKEN })
    // The same borders as the old read's: nothing outside the storage or the chat's folder.
    await expect(r.run("storage.read", { path: "../x", ...args })).rejects.toThrow()
    await expect(r.run("files.read", { session: "s1", path: "../../../etc/passwd", ...args })).rejects.toThrow()
    await expect(r.run("files.read", { session: "s1", path: "/etc/passwd", ...args })).rejects.toThrow()
    // Not asked — the old read, in parts.
    expect((await r.run("storage.read", { path: "chats/c1/report.pdf", raw: true })).base64).toBeDefined()
  })

  test("a large reply goes to the gateway when asked; a small one and an unasked one stay in the channel", async () => {
    const big = Array.from({ length: 400 }, (_, i) => ({ id: `m${i}`, type: "assistant", text: "x".repeat(200) }))
    const r = await rig({ messages: big })
    const got = await r.run("session.messages", { session: "s1", via: "gateway", files_token: TOKEN })
    expect(Object.keys(got).sort()).toEqual(["ok", "reply_file", "size"])
    const kept = JSON.parse(r.gateway.get(String(got.reply_file))!.toString())
    expect(kept.ok).toBe(true)
    expect(JSON.stringify(kept)).toContain("m399")
    expect((await r.run("session.messages", { session: "s1" })).reply_file).toBeUndefined()
    const small = await rig({ messages: big.slice(0, 2) })
    expect((await small.run("session.messages", { session: "s1", via: "gateway", files_token: TOKEN })).reply_file).toBeUndefined()
  })
})

describe("the door by the environment (#1080)", () => {
  test("no address — no door; with one, the calls carry the person's token and name the worker's verbs", async () => {
    expect(filesDoorOf({})).toBeUndefined()
    expect(filesDoorOf({ BUFF_FILES_DOOR: "http://b/k/files" })).toBeUndefined()
    const seen: { url: string; token: string | null; body: unknown }[] = []
    const send = (async (url: string, init: RequestInit) => {
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body
      seen.push({ url, token: new Headers(init.headers).get("x-files-token"), body })
      if (url.includes("/take")) return Response.json({ size: 5 })
      if (url.includes("/give")) return Response.json({ id: "g", size: 7 })
      return Response.json({ id: "p", size: 3 })
    }) as unknown as typeof fetch
    const door = filesDoorOf({ BUFF_FILES_DOOR: "http://b/k/files/", BUFF_FILES_UPLOADS: "/var/lib/buff/uploads" }, send)!
    expect(door.uploads).toBe("/var/lib/buff/uploads")
    expect(await door.take(TOKEN, ID, "/home/user/a", 9)).toBe(5)
    expect(await door.give(TOKEN, "/home/user/a", { name: "a", type: "t/x" })).toEqual({ id: "g", size: 7 })
    expect(await door.put(TOKEN, new Uint8Array([1, 2, 3]), "r e.json", "application/json")).toEqual({ id: "p", size: 3 })
    expect(seen.map((s) => [s.url, s.token])).toEqual([
      ["http://b/k/files/take", TOKEN],
      ["http://b/k/files/give", TOKEN],
      ["http://b/k/files/put?name=r%20e.json&type=application%2Fjson", TOKEN],
    ])
    expect(seen[0]!.body).toEqual({ id: ID, path: "/home/user/a", max_bytes: 9 })
    expect(seen[1]!.body).toEqual({ path: "/home/user/a", name: "a", type: "t/x" })
  })

  test("the worker's refusals become words for the person", async () => {
    const door = (status: number) =>
      filesDoorOf({ BUFF_FILES_DOOR: "http://b", BUFF_FILES_UPLOADS: "/u" }, (async () =>
        Response.json({ error: "x" }, { status })) as unknown as typeof fetch)!
    // The refusal's English source: the words themselves follow the machine's language.
    const said = (p: Promise<unknown>) => p.then(() => "", (e: { source?: string }) => e.source)
    const MB3 = 3 * 1024 * 1024
    expect(await said(door(401).take(TOKEN, ID, "/a", MB3))).toBe("The file access has expired — try again")
    expect(await said(door(404).take(TOKEN, ID, "/a", MB3))).toBe("No such file")
    expect(await said(door(413).take(TOKEN, ID, "/a", MB3))).toBe("The file is larger than {n} MB")
    expect(await said(door(507).take(TOKEN, ID, "/a", MB3))).toBe("There is no room left for the file")
    expect(await said(door(500).take(TOKEN, ID, "/a", MB3))).toBe("The file could not be transferred — try again")
    const down = filesDoorOf({ BUFF_FILES_DOOR: "http://b", BUFF_FILES_UPLOADS: "/u" }, (async () => {
      throw new Error("ECONNREFUSED")
    }) as unknown as typeof fetch)!
    expect(await said(down.take(TOKEN, ID, "/a", MB3))).toBe("The file could not be transferred — try again")
  })
})

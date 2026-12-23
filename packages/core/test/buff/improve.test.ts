// #1237: chats a person hands over to improve the model. A map plays the server: the machine is right
// when nothing leaves without the person, a chat counts as sent only once kept whole, and what was
// not accepted goes again a day later — and only it.
import { describe, expect, test } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { pack, sha256, type Transfer } from "../../src/buff/improve/document"
import { Improve, type Account, type LocalChat } from "../../src/buff/improve/improve"
import { EMPTY, fileStore, memStore, type State } from "../../src/buff/improve/store"

const HOUR = 3_600_000
const T0 = 1_790_000_000_000
const png = Buffer.alloc(3000, 7)

const said = (id: string, text: string, at: number, more: object = {}) => ({ id, type: "user", text, time: { created: at }, ...more })
const answer = (id: string, text: string, at: number, more: object = {}) => ({
  id,
  type: "assistant",
  model: { providerID: "gw", id: "balanced" },
  content: [{ type: "reasoning", text: "думаю" }, { type: "text", text }],
  time: { created: at, completed: at + 1 },
  ...more,
})
const chat = (id: string, messages: object[], updated = T0 - 1000): Transfer & { row: LocalChat } => ({
  info: { id, title: `Чат ${id}`, time: { updated } },
  messages: messages as Transfer["messages"],
  row: { id, title: `Чат ${id}`, project: null, created: updated - 10, updated, counted: true },
})

function rig(input: { chats?: ReturnType<typeof chat>[]; state?: Partial<State>; every?: number } = {}) {
  let now = T0
  const chats = new Map((input.chats ?? [chat("a", [said("u1", "привет", T0 - 5000), answer("a1", "ответ", T0 - 4000)])]).map((c) => [c.row.id, c]))
  const helpers = new Map<string, Transfer[]>()
  const store = memStore({ ...EMPTY, ...input.state })
  const gateway = new Map<string, Uint8Array[]>()
  const files = new Map<string, Uint8Array>()
  const kept = new Map<string, Record<string, unknown>>()
  const asked: Record<string, unknown>[] = []
  const server = { open: true, down: false, person: null as { off: boolean; since: number } | null, status: 200 }
  let account: Account | null = null
  let idle = 0
  const hooks = { store: async () => {}, busy: false }
  const ask = async (body: Record<string, unknown>, who: Account | null): Promise<Record<string, unknown>> => {
    asked.push({ ...body, ...(who ? { login: who.login } : {}) })
    if (server.down) throw new Error("the gateway does not answer")
    switch (body.act) {
      case "state":
        return { ok: true, open: server.open, every: input.every ?? 50, retry_hours: 24, piece_bytes: 1000, person: server.person }
      case "missing":
        return { ok: true, missing: (body.blobs as string[]).filter((sha) => !files.has(sha)) }
      case "fetch": {
        const bytes = Buffer.concat(gateway.get(String(body.file)) ?? [])
        if (sha256(bytes) !== body.sha || bytes.length !== body.size) return { ok: true, state: "failed", reason: "mismatch" }
        files.set(String(body.sha), bytes)
        return { ok: true, state: "stored" }
      }
      case "store":
        await hooks.store()
        kept.set(String(body.chat), { ...body, login: who?.login })
        return { ok: true, stored: true }
      case "list":
        return {
          ok: true,
          chats: Array.from(kept.values()).map((c) => ({ peer: "me", chat: c.chat, title: c.title, sent_at: new Date(now).toISOString() })),
        }
      case "remove":
        if (body.all) kept.clear()
        else kept.delete(String(body.chat))
        return { ok: true, deleted: 1 }
      default:
        return { ok: true }
    }
  }
  const improve = new Improve({
    store,
    chats: async () => Array.from(chats.values()).map((c) => c.row),
    transfer: async (id) => (chats.has(id) ? { chat: chats.get(id)!, helpers: helpers.get(id) ?? [] } : null),
    read: async () => undefined,
    busy: async () => hooks.busy,
    ask,
    account: async () => account,
    files: {
      base: "https://files.test",
      token: () => "t",
      sleep: async () => {},
      fetch: (async (url: string, init: { method: string; body: Uint8Array | string }) => {
        const [, , id, last] = new URL(url).pathname.split("/")
        if (server.status === 200 && init.method === "PUT") {
          const pieces = gateway.get(id!) ?? []
          pieces[Number(last)] = Buffer.from(init.body as Uint8Array)
          gateway.set(id!, pieces)
        }
        return new Response("{}", { status: server.status })
      }) as unknown as typeof fetch,
    },
    machine: () => "me",
    changed: () => {},
    idle: async () => void idle++,
    version: "1.0",
    now: () => now,
    gzip: (text) => gzipSync(text),
    warn: () => {},
  })
  return {
    improve,
    store,
    chats,
    helpers,
    server,
    files,
    kept,
    asked,
    hooks,
    idle: () => idle,
    signIn: (who: Account | null) => void (account = who),
    tick: (ms: number) => void (now += ms),
    acts: () => asked.map((a) => a.act),
    document: (id: string) =>
      JSON.parse(gunzipSync(files.get(String(kept.get(id)!.doc))!).toString("utf8")) as {
        chat: Transfer
        helpers: Transfer[]
      },
    async send(...ids: string[]) {
      await improve.send(ids)
      await improve.work()
    },
  }
}

describe("what leaves the machine", () => {
  test("the whole chat: words, thinking, the model of each answer, helpers — and each file once", async () => {
    const image = { mime: "image/png", name: "a.png", data: png.toString("base64") }
    const shot = { type: "file", mime: "image/png", uri: `data:image/png;base64,${png.toString("base64")}` }
    const r = rig({
      chats: [
        chat("a", [
          said("u1", "смотри", T0 - 5000, { files: [image] }),
          answer("a1", "вижу", T0 - 4000, { content: [{ type: "tool", name: "read", state: { status: "completed", input: {}, content: [shot] } }] }),
        ]),
      ],
    })
    r.helpers.set("a", [chat("h", [answer("h1", "помог", T0 - 3000)])])
    await r.send("a")
    const got = r.document("a")
    expect(JSON.stringify(got)).not.toContain(png.toString("base64").slice(0, 40))
    expect(got.chat.messages[0]!.files).toEqual([{ ...image, data: `blob:${sha256(png)}` }])
    expect(JSON.stringify(got.chat.messages[1])).toContain(`blob:${sha256(png)};image/png`)
    expect(got.helpers[0]!.messages[0]).toMatchObject({ id: "h1", model: { providerID: "gw", id: "balanced" } })
    expect(Array.from(r.files.keys()).toSorted()).toEqual([sha256(png), String(r.kept.get("a")!.doc)].toSorted())
    expect(r.kept.get("a")).toMatchObject({ info: { messages: 3, helpers: 1, models: ["gw/balanced"], version: "1.0" } })
  })

  test("only what was in the chat when the person agreed", async () => {
    const r = rig({
      chats: [
        chat("a", [said("u1", "до", T0 - 5000), answer("a1", "шёл", T0 - 10, { time: { created: T0 - 10, completed: T0 + 5 } }), said("u2", "после", T0 + 10)]),
      ],
    })
    r.server.down = true
    await r.send("a")
    r.server.down = false
    r.tick(25 * HOUR)
    await r.improve.work()
    expect(r.document("a").chat.messages.map((m) => m.id)).toEqual(["u1"])
  })

  test("nothing without the person: neither looking nor answering sends a chat", async () => {
    const r = rig()
    await r.improve.status()
    await r.improve.chats()
    await r.improve.answer("later")
    await r.improve.work()
    expect(r.acts()).toEqual(["state"])
  })

  test("a chat not on the machine's list is not sent", async () => {
    const r = rig()
    await r.send("nope")
    expect(r.kept.size).toBe(0)
  })
})

describe("sent once", () => {
  test("an unchanged chat is offered no more, a renamed one neither, a continued one as changed", async () => {
    const r = rig()
    await r.send("a")
    expect(await r.improve.chats()).toEqual([])
    const a = r.chats.get("a")!
    r.chats.set("a", { ...a, row: { ...a.row, title: "Новое имя", updated: T0 + 100 } })
    r.tick(1000)
    expect(await r.improve.chats()).toEqual([])
    r.chats.set("a", { ...a, messages: [...a.messages, said("u2", "ещё", T0 + 200)], row: { ...a.row, updated: T0 + 201 } })
    expect(await r.improve.chats()).toMatchObject([{ id: "a", changed: true }])
  })

  test("what the server has does not travel again with the changed chat", async () => {
    const image = { mime: "image/png", name: "a.png", data: png.toString("base64") }
    const r = rig({ chats: [chat("a", [said("u1", "смотри", T0 - 5000, { files: [image] })])] })
    await r.send("a")
    const a = r.chats.get("a")!
    r.tick(1000)
    r.chats.set("a", { ...a, messages: [...a.messages, said("u2", "ещё", T0 + 200)], row: { ...a.row, updated: T0 + 201 } })
    const before = r.asked.length
    await r.send("a")
    expect(r.asked.slice(before).filter((x) => x.act === "fetch").map((x) => x.sha)).toEqual([r.kept.get("a")!.doc])
  })

  test("deleted from another computer — may be sent again; accepted meanwhile — stays sent", async () => {
    const r = rig()
    await r.send("a")
    r.kept.clear()
    expect(await r.improve.sent()).toEqual([])
    expect((await r.improve.chats()).map((c) => c.id)).toEqual(["a"])
  })
})

describe("not accepted", () => {
  test("a day later, and only what was not accepted", async () => {
    const r = rig({ chats: ["a", "b"].map((id) => chat(id, [said(`u${id}`, id, T0 - 5000)])) })
    r.hooks.store = async () => {
      if (r.kept.size === 1) throw new Error("the disk is full")
    }
    await r.send("a", "b")
    expect(r.kept.size).toBe(1)
    const waiting = (await r.improve.sent()).filter((c) => c.state === "waiting")
    expect(waiting).toHaveLength(1)
    expect(waiting[0]!.at).toBe(T0 + 24 * HOUR)
    r.hooks.store = async () => {}
    r.tick(23 * HOUR)
    const before = r.asked.length
    await r.improve.work()
    expect(r.asked.length).toBe(before)
    r.tick(HOUR)
    await r.improve.work()
    expect(r.kept.size).toBe(2)
    expect(r.asked.slice(before).filter((x) => x.act === "store").map((x) => x.chat)).toEqual([waiting[0]!.id])
  })

  test("the gateway refuses, or the server is closed: the chat waits, nothing is called sent", async () => {
    for (const spoil of [(r: ReturnType<typeof rig>) => (r.server.status = 507), (r: ReturnType<typeof rig>) => (r.server.open = false)]) {
      const r = rig()
      spoil(r)
      await r.send("a")
      expect((await r.improve.sent()).map((c) => c.state)).toEqual(["waiting"])
      expect((await r.store.get()).accepted).toEqual({})
    }
  })

  test("a chat deleted on the machine leaves the queue; a cancelled one is not kept", async () => {
    const r = rig()
    r.server.down = true
    await r.send("a")
    await r.improve.deleted("a")
    expect((await r.store.get()).queue).toEqual([])
    r.server.down = false
    r.hooks.store = async () => void (await r.store.change((s) => ({ ...s, queue: [] })))
    await r.send("a")
    expect(r.kept.size).toBe(0)
    expect((await r.store.get()).accepted).toEqual({})
  })

  test("the queue and the refusal survive a restart; an unreadable file is not taken for an empty one", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "improve-"))
    await fileStore(dir).change((s) => ({ ...s, off: true, queue: [{ chat: "a", title: "A", consentAt: 1, login: null, nextAt: 5 }] }))
    expect(await fileStore(dir).get()).toMatchObject({ off: true, queue: [{ chat: "a", nextAt: 5 }] })
    await writeFile(path.join(dir, "improve.json"), "{ broken")
    expect(fileStore(dir).get()).rejects.toThrow()
  })
})

describe("whose chats", () => {
  test("agreed from an account — sent from it; signed out meanwhile — waits", async () => {
    const r = rig()
    r.signIn({ login: "ivan", token: "t" })
    r.server.down = true
    await r.send("a")
    r.server.down = false
    r.signIn(null)
    r.tick(25 * HOUR)
    await r.improve.work()
    expect(r.kept.size).toBe(0)
    r.signIn({ login: "ivan", token: "t2" })
    r.tick(25 * HOUR)
    await r.improve.work()
    expect(r.kept.get("a")).toMatchObject({ login: "ivan" })
  })
})

describe("the offer", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => chat(`c${i}`, [said(`u${i}`, "x", T0 - 5000)], T0 - 1000 + i))

  test("after every so many new chats, at once for those who have them already", async () => {
    const few = rig({ chats: many(4), every: 5 })
    expect(await few.improve.status()).toMatchObject({ available: true, offer: false })
    const r = rig({ chats: many(5), every: 5 })
    expect(await r.improve.status()).toMatchObject({ offer: true, off: false, signedIn: false })
    await r.improve.answer("later")
    expect(await r.improve.status()).toMatchObject({ offer: false })
    for (const c of many(10).slice(5)) r.chats.set(c.row.id, c)
    expect(await r.improve.status()).toMatchObject({ offer: true })
  })

  test("never while a chat is at work", async () => {
    const r = rig({ chats: many(5), every: 5 })
    r.hooks.busy = true
    expect(await r.improve.status()).toMatchObject({ available: true, offer: false })
    r.hooks.busy = false
    expect(await r.improve.status()).toMatchObject({ offer: true })
  })

  test("automations and imported chats do not count; a deleted chat stays counted", async () => {
    const r = rig({ chats: many(5), every: 5 })
    for (const c of r.chats.values()) Object.assign(c.row, { counted: false })
    expect(await r.improve.status()).toMatchObject({ offer: false })
    const d = rig({ chats: many(4), every: 5 })
    await d.improve.status()
    d.chats.delete("c0")
    const [last] = many(5).slice(4)
    d.chats.set("c4", last!)
    expect(await d.improve.status()).toMatchObject({ offer: true })
  })

  test("«no» is for good — until turned on; a chat sent from the menu does not undo it", async () => {
    const r = rig({ chats: many(5), every: 5 })
    await r.improve.answer("no")
    await r.send("c0")
    for (const c of many(20)) r.chats.set(c.row.id, c)
    expect(await r.improve.status()).toMatchObject({ offer: false, off: true })
    await r.improve.answer("on")
    for (const c of many(30)) r.chats.set(c.row.id, c)
    expect(await r.improve.status()).toMatchObject({ offer: true, off: false })
  })

  test("signed in, the account's count and refusal rule", async () => {
    const r = rig({ chats: many(1), every: 5 })
    r.signIn({ login: "ivan", token: "t" })
    r.server.person = { off: false, since: 7 }
    expect(await r.improve.status()).toMatchObject({ offer: true, signedIn: true })
    r.server.person = { off: true, since: 7 }
    r.tick(2 * HOUR)
    expect(await r.improve.status()).toMatchObject({ offer: false, off: true })
    await r.send("c0")
    expect(r.asked.filter((a) => a.act === "answer").at(-1)).toMatchObject({ off: true })
  })

  test("the server does not take chats, or does not answer — there is nothing to offer", async () => {
    for (const key of ["open", "down"] as const) {
      const r = rig({ chats: many(5), every: 5 })
      Object.assign(r.server, { [key]: key === "down" })
      expect(await r.improve.status()).toMatchObject({ available: false, offer: false })
    }
  })
})

test("the fingerprint is the talk itself: the title and the viewing do not change it", async () => {
  const one = chat("a", [said("u1", "привет", 1)])
  const print = async (c: Transfer) => (await pack({ chat: c, helpers: [], consentAt: T0, version: "1", read: async () => undefined })).fingerprint
  expect(await print(one)).toBe(await print({ ...one, info: { title: "другое", time: { viewed: 5 } } }))
  expect(await print(one)).not.toBe(await print(chat("a", [said("u1", "привет!", 1)])))
})

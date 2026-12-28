// Публичные ссылки Buff Code (#816): запись у машины, индекс у шлюза; зритель получает документ
// по правилам ссылки; удаление источника кончает ссылку; без шлюза ссылка не создаётся.
import { describe, expect, test } from "bun:test"
import { mkdtemp, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { RefusalError, SHARE_FILE, SHARE_VIEW, type ShareDocument, type ShareFileChunk } from "@buff/mobile-protocol"
import { attachedFile, buildDocument, sentFile, type StoredMessage } from "../../src/buff/share/document"
import { ShareLinks, type LinkPorts } from "../../src/buff/share/links"
import {
  fileShareStore,
  hashPassword,
  memShareStore,
  verifyPassword,
  type ShareRecord,
} from "../../src/buff/share/store"

const ID = "S".repeat(22)
const png = Buffer.alloc(100 * 1024, 7).toString("base64")
const messages: StoredMessage[] = [
  {
    id: "u1",
    type: "user",
    text: "Покажи файл",
    files: [{ data: png, mime: "image/png", name: "shot.png" }],
    time: { created: 1000 },
  },
  {
    id: "a1",
    type: "assistant",
    time: { created: 2000 },
    content: [
      { type: "reasoning", text: "думаю" },
      {
        type: "tool",
        id: "t1",
        name: "read",
        state: { status: "completed", input: { path: "a.ts" }, content: [{ type: "text", text: "const a = 1" }] },
      },
      { type: "text", text: "Вот файл." },
    ],
  },
  { id: "c1", type: "compaction", description: "Контекст сжат", time: { created: 2500 } },
  { id: "u2", type: "user", text: "Спасибо", time: { created: 3000 } },
  {
    id: "a2",
    type: "assistant",
    time: { created: 4000 },
    content: [
      { type: "tool", id: "t2", name: "bash", state: { status: "error", input: "ls", error: { message: "boom" } } },
    ],
  },
]

// #892: what the window and the phone show as cards and lines of their own.
const handed: StoredMessage[] = [
  {
    id: "a9",
    type: "assistant",
    time: { created: 1 },
    content: [
      {
        type: "tool",
        id: "t9",
        name: "send_file",
        state: {
          status: "completed",
          input: { path: "/work/out/TEXT.md", note: "Готовый текст" },
          content: [{ type: "text", text: "Sent to the user: out/TEXT.md" }],
          metadata: {
            sent: { file: "out/TEXT.md", name: "TEXT.md", mime: "text/markdown", bytes: 2048, note: "Готовый текст" },
          },
        },
      },
      { type: "text", text: "Файл готов." },
    ],
  },
  {
    id: "g1",
    type: "synthetic",
    description: "Цель достигнута",
    metadata: { source: "buff-goal", summary: "Тесты зелёные" },
    time: { created: 2 },
  },
  { id: "y1", type: "synthetic", description: "Shell output", metadata: { source: "shell" }, time: { created: 3 } },
  { id: "a10", type: "assistant", time: { created: 4 }, content: [], error: { message: "Модель недоступна" } },
]
const handedMessages = handed

const record = (over: Partial<ShareRecord> = {}): ShareRecord => ({
  id: ID,
  session: "s1",
  messages: [],
  title: "Моя ссылка",
  pass: null,
  expiresAt: null,
  tools: false,
  live: false,
  enabled: true,
  created: 5,
  published: true,
  ...over,
})

describe("store", () => {
  test("passwords are kept as scrypt hashes with a salt, never in the clear", () => {
    const stored = hashPassword("секрет")
    expect(stored.hash).not.toContain("секрет")
    expect(verifyPassword(stored, "секрет")).toBe(true)
    expect(verifyPassword(stored, "Секрет")).toBe(false)
    expect(hashPassword("секрет").salt).not.toBe(stored.salt)
  })

  test("the file store is the owner's only and round-trips records", async () => {
    const dir = path.join(await mkdtemp(path.join(os.tmpdir(), "share-")), "share")
    const store = fileShareStore(dir)
    await store.save(record())
    expect((await stat(path.join(dir, "links.json"))).mode & 0o777).toBe(0o600)
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
    expect((await fileShareStore(dir).get(ID))?.title).toBe("Моя ссылка")
    await store.remove(ID)
    expect(await store.list()).toEqual([])
  })
})

describe("document", () => {
  // Found in the v0.31.0 acceptance: «Система: Instructions updated: core/codemode» stood on a
  // public page between the request and the answer. That record is the engine's note to itself.
  test("the engine's own note that its instructions changed is not on the page; a compaction's line is", () => {
    const withNote: StoredMessage[] = [
      { id: "u1", type: "user", text: "Привет", time: { created: 1 } },
      { id: "s1", type: "system", description: "Instructions updated: core/codemode", time: { created: 2 } },
      { id: "a1", type: "assistant", time: { created: 3 }, content: [{ type: "text", text: "Здравствуйте." }] },
      { id: "c1", type: "compaction", description: "Контекст сжат", time: { created: 4 } },
    ]
    for (const tools of [false, true]) {
      const page = buildDocument(record({ tools }), withNote, { limit: 50 }, "Чат")
      expect(page.items.map((i) => i.id)).toEqual(["u1", "a1", "c1"])
      expect(JSON.stringify(page)).not.toContain("Instructions updated")
    }
  })

  test("a whole session: text and files; tools and reasoning only when the link shows them", () => {
    const plain = buildDocument(record(), messages, { limit: 50 }, "Чат")
    expect(plain.kind).toBe("session")
    expect(plain.title).toBe("Моя ссылка")
    expect(plain.items.map((i) => i.id)).toEqual(["u1", "a1", "c1", "u2"])
    expect(plain.items[0]!.parts).toEqual([
      { kind: "text", text: "Покажи файл" },
      { kind: "file", file: { id: "u1:0", name: "shot.png", mime: "image/png", size: 100 * 1024 } },
    ])
    expect(plain.items[1]!.parts).toEqual([{ kind: "text", text: "Вот файл." }])
    expect(plain.items[2]!.role).toBe("system")
    const withTools = buildDocument(record({ tools: true }), messages, { limit: 50 }, "Чат")
    expect(withTools.items[1]!.parts.map((p) => p.kind)).toEqual(["reasoning", "tool", "text"])
    expect(withTools.items[1]!.parts[1]).toEqual({
      kind: "tool",
      name: "read",
      title: "read",
      status: "done",
      input: '{\n  "path": "a.ts"\n}',
      output: "const a = 1",
    })
    expect(withTools.items.at(-1)!.parts[0]).toEqual({
      kind: "tool",
      name: "bash",
      title: "bash",
      status: "error",
      input: "ls",
      output: "boom",
    })
  })

  test("a tool's input and output go into the document whole, however long (#903)", () => {
    const long = "строка вывода\n".repeat(2_000)
    const doc = buildDocument(
      record({ tools: true }),
      [
        {
          id: "a9",
          type: "assistant",
          time: { created: 1 },
          content: [
            { type: "tool", id: "t9", name: "execute", state: { status: "completed", input: long, content: [{ type: "text", text: long }] } },
          ],
        } as StoredMessage,
      ],
      { limit: 50 },
      "Чат",
    )
    expect(doc.items[0]!.parts[0]).toMatchObject({ kind: "tool", input: long, output: long })
  })

  test("a subagent call names its own session (#893); other calls and a call without one do not", () => {
    const call = (id: string, name: string, metadata?: Record<string, unknown>): StoredMessage => ({
      id,
      type: "assistant",
      time: { created: 1 },
      content: [
        {
          type: "tool",
          id: `t-${id}`,
          name,
          state: { status: "completed", input: { description: "Тесты" }, ...(metadata ? { metadata } : {}) },
        },
      ],
    })
    const doc = buildDocument(
      record({ tools: true }),
      [
        call("a", "subagent", { sessionID: "ses_child" }),
        call("b", "subagent"),
        call("c", "bash", { sessionID: "ses_x" }),
      ],
      { limit: 50 },
      "Чат",
    )
    expect(doc.items.map((i) => (i.parts[0] as { session?: string }).session)).toEqual([
      "ses_child",
      undefined,
      undefined,
    ])
  })

  test("a file the agent handed over is a file of the document — with its note, whether tools show or not (#892)", () => {
    for (const tools of [false, true]) {
      const doc = buildDocument(record({ tools }), handed, { limit: 50 }, "Чат")
      expect(doc.items[0]!.parts).toEqual([
        {
          kind: "file",
          file: { id: "a9:s0", name: "TEXT.md", mime: "text/markdown", size: 2048 },
          note: "Готовый текст",
        },
        { kind: "text", text: "Файл готов." },
      ])
    }
  })

  test("a goal or workflow notice and a failed turn are lines of the document; other service records are not (#892)", () => {
    const doc = buildDocument(record(), handed, { limit: 50 }, "Чат")
    expect(doc.items.map((i) => [i.id, i.role])).toEqual([
      ["a9", "assistant"],
      ["g1", "system"],
      ["a10", "assistant"],
    ])
    expect(doc.items[1]!.parts).toEqual([{ kind: "notice", label: "Цель достигнута", summary: "Тесты зелёные" }])
    expect(doc.items[2]!.parts).toEqual([{ kind: "notice", label: "Модель недоступна", tone: "error" }])
  })

  test("a handed file is found by its id for reading; a message outside the selection has none (#892)", () => {
    expect(sentFile(record(), handed, "a9:s0")).toEqual({
      path: "out/TEXT.md",
      name: "TEXT.md",
      mime: "text/markdown",
      size: 2048,
    })
    expect(sentFile(record({ messages: ["g1"] }), handed, "a9:s0")).toBeNull()
    expect(sentFile(record(), handed, "a9:s1")).toBeNull()
    expect(sentFile(record(), handed, "a9:0")).toBeNull()
  })

  test("selected messages only, in session order; the session title stands in for an empty one", () => {
    const doc = buildDocument(record({ messages: ["u2", "a1"], title: "" }), messages, { limit: 50 }, "Чат")
    expect(doc.kind).toBe("messages")
    expect(doc.title).toBe("Чат")
    expect(doc.items.map((i) => i.id)).toEqual(["a1", "u2"])
  })

  test("pages follow limit/after/next", () => {
    const first = buildDocument(record(), messages, { limit: 2 }, "")
    expect(first.items.map((i) => i.id)).toEqual(["u1", "a1"])
    expect(first.next).toBe("a1")
    const second = buildDocument(record(), messages, { after: "a1", limit: 2 }, "")
    expect(second.items.map((i) => i.id)).toEqual(["c1", "u2"])
    expect(second.next).toBeNull()
  })

  test("a file is read from its message; a message outside the selection has no files", () => {
    const { file, bytes } = attachedFile(record(), messages, "u1:0")!
    expect([file.name, file.size, bytes.length]).toEqual(["shot.png", 100 * 1024, 100 * 1024])
    expect(attachedFile(record({ messages: ["a1"] }), messages, "u1:0")).toBeNull()
    expect(attachedFile(record(), messages, "u1:9")).toBeNull()
    expect(attachedFile(record(), messages, "nope")).toBeNull()
  })
})

describe("links", () => {
  function rig(over: Partial<LinkPorts> = {}) {
    const gateway: { published: Record<string, number | null>; revoked: string[]; up: boolean } = {
      published: {},
      revoked: [],
      up: true,
    }
    const sessions = new Map<string, { title: string; active?: boolean; parent?: string }>([
      ["s1", { title: "Чат" }],
    ])
    let now = 10_000
    const ports: LinkPorts = {
      store: memShareStore(),
      gatewayHost: "dev.buff.systems",
      async publish(id, expiresAt) {
        if (!gateway.up) return false
        gateway.published[id] = expiresAt
        return true
      },
      async revoke(id) {
        if (!gateway.up) return false
        gateway.revoked.push(id)
        delete gateway.published[id]
        return true
      },
      async session(id) {
        return sessions.get(id) ?? null
      },
      async messages() {
        return messages
      },
      now: () => now,
      newId: () => ID,
      ...over,
    }
    return { links: new ShareLinks(ports), ports, gateway, sessions, tick: (ms: number) => (now += ms) }
  }

  test("a link is published at the gateway and shown with its address; without the gateway none is made", async () => {
    const r = rig()
    const made = await r.links.create({
      session: "s1",
      title: "  Разбор  ",
      pass: "pw",
      expiresAt: 20_000,
      tools: true,
    })
    expect(made).toMatchObject({
      id: ID,
      link: `https://dev.buff.systems/share/${ID}`,
      title: "Разбор",
      hasPass: true,
      expiresAt: 20_000,
      tools: true,
      kind: "session",
      published: true,
    })
    expect(r.gateway.published).toEqual({ [ID]: 20_000 })
    expect((await r.links.list()).length).toBe(1)
    await expect(r.links.create({ session: "s1", title: "   " })).rejects.toBeInstanceOf(RefusalError)
    await expect(r.links.create({ session: "nope", title: "x" })).rejects.toBeInstanceOf(RefusalError)
    r.gateway.up = false
    await expect(r.links.create({ session: "s1", title: "x" })).rejects.toThrow(/dev.buff.systems/)
    expect((await r.links.list()).length).toBe(1)
  })

  test("the viewer gets the document by the link's rules: password, expiry, switched off, removed", async () => {
    const r = rig()
    await r.links.create({ session: "s1", title: "Разбор", pass: "pw", expiresAt: 20_000 })
    expect(await r.links.serve(SHARE_VIEW, { id: ID })).toEqual({ ok: true, refused: "password" })
    expect(await r.links.serve(SHARE_VIEW, { id: ID, pass: "wrong" })).toEqual({ ok: true, refused: "password" })
    const ok = await r.links.serve(SHARE_VIEW, { id: ID, pass: "pw", limit: 2 })
    const doc = ok.document as ShareDocument
    expect(doc.title).toBe("Разбор")
    expect(doc.active).toBeUndefined()
    // A live link (#823): the tail, and whether the session is being worked on.
    r.sessions.set("s1", { title: "Чат", active: true })
    await r.links.update(ID, { live: true })
    const live = (await r.links.serve(SHARE_VIEW, { id: ID, pass: "pw", limit: 1, tail: true }))
      .document as ShareDocument
    expect(live.items.map((i) => i.id)).toEqual(["u2"])
    expect(live.active).toBe(true)
    await r.links.update(ID, { live: false })
    expect(doc.items.length).toBe(2)
    expect(doc.next).toBe("a1")
    const chunk = await r.links.serve(SHARE_FILE, { id: ID, pass: "pw", file: "u1:0" })
    expect((chunk.chunk as { next: number }).next).toBe(96 * 1024)
    await expect(r.links.serve(SHARE_FILE, { id: ID, pass: "pw", file: "u1:5" })).rejects.toBeInstanceOf(RefusalError)
    await r.links.update(ID, { enabled: false })
    expect(await r.links.serve(SHARE_VIEW, { id: ID, pass: "pw" })).toEqual({ ok: true, refused: "disabled" })
    await r.links.update(ID, { enabled: true, pass: null })
    expect((await r.links.serve(SHARE_VIEW, { id: ID })).document).toBeDefined()
    r.tick(20_000)
    expect(await r.links.serve(SHARE_VIEW, { id: ID })).toEqual({ ok: true, refused: "expired" })
    await r.links.update(ID, { expiresAt: null })
    expect(r.gateway.published[ID]).toBeNull()
    expect((await r.links.serve(SHARE_VIEW, { id: ID })).document).toBeDefined()
    await r.links.remove(ID)
    expect(r.gateway.revoked).toEqual([ID])
    expect(await r.links.serve(SHARE_VIEW, { id: ID })).toEqual({ ok: true, refused: "missing" })
    await expect(r.links.serve(SHARE_VIEW, { id: "bad" })).rejects.toBeInstanceOf(RefusalError)
    await expect(r.links.serve("session.prompt", {})).rejects.toBeInstanceOf(RefusalError)
    await expect(r.links.serve(SHARE_VIEW, { id: ID, limit: -1 })).rejects.toBeInstanceOf(RefusalError)
  })

  // #893: a subagent's own session reads through the link of its parent — whole sessions with tools only.
  test("a subagent's session is read with `sub`: a descendant of the shared session, while the link shows tools", async () => {
    const child: StoredMessage[] = [
      { id: "cu", type: "user", text: "Напиши тесты", time: { created: 1 } },
      { id: "ca", type: "assistant", time: { created: 2 }, content: [{ type: "text", text: "Готово" }] },
    ]
    const r = rig({ messages: async (session) => (session === "s1" ? messages : child) })
    r.sessions.set("child", { title: "Тесты округления", parent: "s1" })
    r.sessions.set("grandchild", { title: "Внук", parent: "child" })
    r.sessions.set("stranger", { title: "Чужая" })
    await r.links.create({ session: "s1", title: "Разбор", tools: true })
    const doc = (await r.links.serve(SHARE_VIEW, { id: ID, sub: "child" })).document as ShareDocument
    expect(doc.title).toBe("Тесты округления")
    expect(doc.kind).toBe("session")
    expect(doc.sub).toBe("child")
    expect(((await r.links.serve(SHARE_VIEW, { id: ID })).document as ShareDocument).sub).toBeUndefined()
    expect(doc.items.map((i) => i.id)).toEqual(["cu", "ca"])
    expect(((await r.links.serve(SHARE_VIEW, { id: ID, sub: "grandchild" })).document as ShareDocument).title).toBe(
      "Внук",
    )
    // Not of this session, unknown, or the session itself — there is no such page.
    for (const sub of ["stranger", "nope", "s1"])
      expect(await r.links.serve(SHARE_VIEW, { id: ID, sub })).toEqual({ ok: true, refused: "missing" })
    // The link's rules stand: without tools the subagents are not shown at all.
    await r.links.update(ID, { tools: false })
    expect(await r.links.serve(SHARE_VIEW, { id: ID, sub: "child" })).toEqual({ ok: true, refused: "missing" })
  })

  test("a handed file is read from the session's folder in chunks; a file that is gone is refused (#892)", async () => {
    const bytes = Buffer.alloc(100 * 1024, 5)
    const asked: [string, string][] = []
    const r = rig({
      messages: async () => handedMessages,
      read: async (session, file) => (
        asked.push([session, file]),
        file === "out/TEXT.md" ? new Uint8Array(bytes) : null
      ),
    })
    await r.links.create({ session: "s1", title: "Разбор" })
    const first = (await r.links.serve(SHARE_FILE, { id: ID, file: "a9:s0" })).chunk as ShareFileChunk
    expect(first.file).toEqual({ id: "a9:s0", name: "TEXT.md", mime: "text/markdown", size: 100 * 1024 })
    expect(first.next).toBe(96 * 1024)
    const rest = (await r.links.serve(SHARE_FILE, { id: ID, file: "a9:s0", from: first.next! })).chunk as ShareFileChunk
    expect(rest.next).toBeNull()
    expect(Buffer.from(first.data, "base64").length + Buffer.from(rest.data, "base64").length).toBe(100 * 1024)
    expect(asked[0]).toEqual(["s1", "out/TEXT.md"])
    // The next chunk comes from the bytes already read (#897): neither the session nor the file is read again.
    expect(asked.length).toBe(1)
    await expect(r.links.serve(SHARE_FILE, { id: ID, file: "a9:s1" })).rejects.toBeInstanceOf(RefusalError)
    const gone = rig({ messages: async () => handedMessages, read: async () => null })
    await gone.links.create({ session: "s1", title: "Разбор" })
    await expect(gone.links.serve(SHARE_FILE, { id: ID, file: "a9:s0" })).rejects.toBeInstanceOf(RefusalError)
  })

  test("an attachment's bytes are read from its message, once, and only when asked for (#1296)", async () => {
    const bytes = Buffer.alloc(100 * 1024, 7)
    const file = { name: "housing.step", mime: "model/step" }
    const light: StoredMessage[] = [{ id: "u7", type: "user", text: "Вот", files: [{ ...file, size: bytes.length }], time: { created: 1 } }]
    const asked: string[] = []
    const r = rig({
      messages: async () => light,
      message: async (_session, id) => (asked.push(id), { ...light[0]!, files: [{ ...file, data: bytes.toString("base64") }] }),
    })
    await r.links.create({ session: "s1", title: "Разбор" })
    const doc = (await r.links.serve(SHARE_VIEW, { id: ID })).document as ShareDocument
    expect(doc.items[0]!.parts[1]).toEqual({ kind: "file", file: { id: "u7:0", ...file, size: bytes.length } })
    expect(asked).toEqual([])
    const first = (await r.links.serve(SHARE_FILE, { id: ID, file: "u7:0" })).chunk as ShareFileChunk
    const rest = (await r.links.serve(SHARE_FILE, { id: ID, file: "u7:0", from: first.next! })).chunk as ShareFileChunk
    expect(Buffer.concat([first, rest].map((c) => Buffer.from(c.data, "base64"))).equals(bytes)).toBe(true)
    expect(asked).toEqual(["u7"])
    // A message the link does not show gives nothing away.
    await r.links.update(ID, { messages: ["a1"] } as never)
    await expect(r.links.serve(SHARE_FILE, { id: ID, file: "u8:0" })).rejects.toBeInstanceOf(RefusalError)
  })

  test("the page's picture is a screen's copy, the opened one — the file itself (#1296)", async () => {
    const keys: string[] = []
    const r = rig({
      screen: async (key) => (keys.push(key), { mime: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) }),
    })
    await r.links.create({ session: "s1", title: "Разбор" })
    const get = async (args: object) => (await r.links.serve(SHARE_FILE, { id: ID, file: "u1:0", ...args })).chunk as ShareFileChunk
    expect(await get({ screen: true })).toEqual({
      file: { id: "u1:0", name: "shot.png", mime: "image/jpeg", size: 3 },
      data: "AQID",
      from: 0,
      next: null,
    })
    expect((await get({})).file).toMatchObject({ mime: "image/png", size: 100 * 1024 })
    expect(keys).toEqual(["s1\nu1:0"])
  })

  describe("one answer is several records — its handed files go with the chosen one (#899)", () => {
    const send = (id: string, file: string) => ({
      type: "tool" as const,
      id,
      name: "send_file",
      state: {
        status: "completed",
        input: { path: file, note: "" },
        content: [{ type: "text", text: "Sent" }],
        metadata: { sent: { file, name: file.split("/").at(-1)!, mime: "text/plain", bytes: 5 } },
      },
    })
    // Two answers: each hands files over in its steps and says the words in its last record.
    const steps = [
      { id: "u1", type: "user", text: "Собери", time: { created: 1 } },
      { id: "a1", type: "assistant", time: { created: 2 }, content: [send("t1", "out/index.html")] },
      { id: "a2", type: "assistant", time: { created: 3 }, content: [send("t2", "out/REPORT.md")] },
      { id: "a3", type: "assistant", time: { created: 4 }, content: [{ type: "text", text: "Готово." }] },
      { id: "u2", type: "user", text: "Ещё", time: { created: 5 } },
      { id: "b1", type: "assistant", time: { created: 6 }, content: [send("t3", "out/other.txt")] },
      { id: "b2", type: "assistant", time: { created: 7 }, content: [{ type: "text", text: "И это." }] },
    ] as unknown as StoredMessage[]
    const page = { limit: 50 }

    test("the chosen record of an answer shows the files of its earlier steps, before its words", () => {
      const document = buildDocument(record({ messages: ["a3"] }), steps, page, "Чат")
      expect(document.items.map((item) => item.id)).toEqual(["a3"])
      expect(document.items[0]?.parts).toEqual([
        { kind: "file", file: { id: "a1:s0", name: "index.html", mime: "text/plain", size: 5 } },
        { kind: "file", file: { id: "a2:s0", name: "REPORT.md", mime: "text/plain", size: 5 } },
        { kind: "text", text: "Готово." },
      ])
    })

    test("another answer's files stay out; a chosen step keeps its own file once", () => {
      const other = buildDocument(record({ messages: ["b2"] }), steps, page, "Чат")
      expect(other.items[0]?.parts.map((part) => (part.kind === "file" ? part.file.id : part.kind))).toEqual([
        "b1:s0",
        "text",
      ])
      const both = buildDocument(record({ messages: ["a1", "a3"] }), steps, page, "Чат")
      expect(
        both.items.map((item) => item.parts.map((part) => (part.kind === "file" ? part.file.id : part.kind))),
      ).toEqual([["a1:s0"], ["a2:s0", "text"]])
      // Only the prompt is chosen: the answer's files are not part of it.
      expect(buildDocument(record({ messages: ["u1"] }), steps, page, "Чат").items[0]?.parts).toEqual([
        { kind: "text", text: "Собери" },
      ])
    })

    test("such a file is served by the link; a file of an answer that is not chosen is not", () => {
      expect(sentFile(record({ messages: ["a3"] }), steps, "a1:s0")?.name).toBe("index.html")
      expect(sentFile(record({ messages: ["a3"] }), steps, "b1:s0")).toBeNull()
      expect(sentFile(record({ messages: ["u1"] }), steps, "a1:s0")).toBeNull()
    })
  })

  // #992: a page draws the blocks the owner's app draws — the plugins it needs, their views as files.
  describe("chat plugins on the page", () => {
    const drawn: StoredMessage[] = [
      { id: "u1", type: "user", text: "Покажи продажи", time: { created: 1 } },
      {
        id: "a1",
        type: "assistant",
        time: { created: 2 },
        content: [{ type: "text", text: "Вот:\n\n```chart\n{\"series\":[]}\n```\n\n```python\nprint(1)\n```" }],
      },
    ]
    const entries = [
      { id: "charts", origin: "builtin" as const, version: "v1", name: "Графики", blocks: ["chart"], height: 352, enabled: true },
      { id: "mine", origin: "user" as const, version: "v2", name: "Свой график", blocks: ["chart", "map"], enabled: true },
      { id: "secret", origin: "user" as const, version: "v3", name: "Чужое", blocks: ["board"], enabled: true },
    ]
    const views: Record<string, string> = { charts: "<p>charts</p>".repeat(30_000), secret: "<p>secret</p>" }
    const plugged = () =>
      rig({
        async messages() {
          return drawn
        },
        plugins: {
          list: async () => entries,
          view: async (_session, id) => views[id] ?? null,
        },
      })

    test("the document names the plugins that draw its blocks — the one the app would pick — and nothing else", async () => {
      const r = plugged()
      await r.links.create({ session: "s1", title: "Разбор" })
      const got = (await r.links.serve(SHARE_VIEW, { id: ID })) as unknown as { document: ShareDocument }
      expect(got.document.plugins).toEqual([
        { id: "charts", version: "v1", name: "Графики", blocks: ["chart"], height: 352 },
      ])
    })

    test("a plugin's view is a file of the link, in chunks; a plugin the dialog does not use is not given", async () => {
      const r = plugged()
      await r.links.create({ session: "s1", title: "Разбор" })
      const first = (await r.links.serve(SHARE_FILE, { id: ID, file: "plugin.charts", from: 0 })) as unknown as {
        chunk: ShareFileChunk
      }
      expect(first.chunk.file).toMatchObject({ id: "plugin.charts", mime: "text/html", size: views.charts!.length })
      let html = Buffer.from(first.chunk.data, "base64").toString()
      for (let at = first.chunk.next; at !== null; ) {
        const next = (await r.links.serve(SHARE_FILE, { id: ID, file: "plugin.charts", from: at })) as unknown as {
          chunk: ShareFileChunk
        }
        html += Buffer.from(next.chunk.data, "base64").toString()
        at = next.chunk.next
      }
      expect(html).toBe(views.charts!)
      await expect(r.links.serve(SHARE_FILE, { id: ID, file: "plugin.secret", from: 0 })).rejects.toBeInstanceOf(
        RefusalError,
      )
    })

    test("without plugins at the owner every block stays code", async () => {
      const r = rig({
        async messages() {
          return drawn
        },
      })
      await r.links.create({ session: "s1", title: "Разбор" })
      const got = (await r.links.serve(SHARE_VIEW, { id: ID })) as unknown as { document: ShareDocument }
      expect(got.document.plugins).toBeUndefined()
    })
  })

  test("a link of selected messages does not open subagents' sessions", async () => {
    const r = rig()
    r.sessions.set("child", { title: "Тесты", parent: "s1" })
    await r.links.create({ session: "s1", title: "Выбранное", messages: ["u1", "a1"], tools: true })
    expect(await r.links.serve(SHARE_VIEW, { id: ID, sub: "child" })).toEqual({ ok: true, refused: "missing" })
  })

  test("a deleted source ends its links; a revocation the gateway missed waits and is retried", async () => {
    const r = rig()
    await r.links.create({ session: "s1", title: "Разбор" })
    r.gateway.up = false
    expect(await r.links.sourceDeleted("s1")).toBe(1)
    expect(await r.links.list()).toEqual([])
    expect(await r.links.serve(SHARE_VIEW, { id: ID })).toEqual({ ok: true, refused: "deleted" })
    expect(await r.links.pending()).toBe(true)
    r.gateway.up = true
    await r.links.sync()
    expect(r.gateway.revoked).toEqual([ID])
    expect(await r.links.pending()).toBe(false)
    expect(await r.links.serve(SHARE_VIEW, { id: ID })).toEqual({ ok: true, refused: "missing" })
  })

  test("a source that vanished without a word reads as deleted the moment it is asked for", async () => {
    const r = rig()
    await r.links.create({ session: "s1", title: "Разбор" })
    r.sessions.delete("s1")
    expect(await r.links.serve(SHARE_VIEW, { id: ID })).toEqual({ ok: true, refused: "deleted" })
    expect(r.gateway.revoked).toEqual([ID])
  })

  test("a new expiry the gateway did not hear is published at the next sync", async () => {
    const r = rig()
    await r.links.create({ session: "s1", title: "Разбор" })
    r.gateway.up = false
    const changed = await r.links.update(ID, { expiresAt: 50_000 })
    expect(changed.published).toBe(false)
    r.gateway.up = true
    await r.links.sync()
    expect(r.gateway.published[ID]).toBe(50_000)
    expect((await r.links.list())[0]!.published).toBe(true)
  })
})

describe("phone", () => {
  test("the phone's shares.* commands map onto the same actions", async () => {
    const { phoneCommand } = await import("../../src/buff/share/phone")
    const gateway = { up: true }
    const links = new ShareLinks({
      store: memShareStore(),
      gatewayHost: "dev.buff.systems",
      publish: async () => gateway.up,
      revoke: async () => gateway.up,
      session: async () => ({ title: "Чат" }),
      messages: async () => messages,
      now: () => 1,
      newId: () => ID,
    })
    const made = await phoneCommand(links, "shares.create", { session: "s1", title: "С телефона", tools: true })
    expect((made.link as { id: string }).id).toBe(ID)
    expect(((await phoneCommand(links, "shares.list", {})).links as unknown[]).length).toBe(1)
    const changed = await phoneCommand(links, "shares.update", { id: ID, enabled: false, pass: "x" })
    expect(changed.link).toMatchObject({ enabled: false, hasPass: true })
    await expect(phoneCommand(links, "shares.update", {})).rejects.toBeInstanceOf(RefusalError)
    await expect(phoneCommand(links, "shares.other", {})).rejects.toBeInstanceOf(RefusalError)
    expect(await phoneCommand(links, "shares.remove", { id: ID })).toEqual({ ok: true })
    expect(await links.list()).toEqual([])
  })
})

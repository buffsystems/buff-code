// #978: the letters about features. A map plays the server: the machine asks nobody once the offer is
// answered, keeps its key before the letter goes, and forgets a subscription the server no longer has.
import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { managed } from "../../src/buff/news"
import { fileStore, News, type Saved } from "../../src/buff/news/news"

function rig(saved: Saved = {}) {
  let kept = saved
  let now = 1_790_000_000_000
  const said: Record<string, unknown>[] = []
  const server = { open: true, state: "none", ask: "sent", change: "ok", down: false }
  const news = new News({
    store: { get: async () => kept, set: async (next) => void (kept = next) },
    now: () => now,
    ask: async (op, fields) => {
      said.push({ op, ...fields })
      if (server.down) throw new Error("no answer")
      if (op === "news_state") return { ok: true, open: server.open, state: server.state }
      return { ok: true, result: op === "news_ask" ? server.ask : server.change }
    },
  })
  return { news, server, said, kept: () => kept, later: (ms: number) => void (now += ms) }
}

test("the offer shows while the server sends letters, and asks it only now and then", async () => {
  const r = rig()
  expect(await r.news.offered()).toBe(true)
  expect(await r.news.offered()).toBe(true)
  expect(r.said).toHaveLength(1)
  // A random key only to ask: nothing is kept for a person who has not subscribed.
  expect(r.kept()).toEqual({})
  r.server.open = false
  r.later(11 * 60_000)
  expect(await r.news.offered()).toBe(false)
})

test("a closed offer stays closed, and nobody is asked", async () => {
  const r = rig()
  await r.news.close()
  expect(await r.news.offered()).toBe(false)
  expect(r.said).toEqual([])
})

test("asking for the letter keeps the address, and the offer is over", async () => {
  const r = rig()
  let changes = 0
  r.news.watch(() => changes++)
  expect(await r.news.ask("  ivan@example.com ", "window")).toBe("sent")
  expect(r.said[0]).toMatchObject({ op: "news_ask", email: "ivan@example.com", source: "window" })
  expect(r.said[0].ref).toMatch(/^[A-Za-z0-9_-]{22,64}$/)
  expect(r.kept()).toEqual({ ref: r.said[0].ref as string, email: "ivan@example.com" })
  expect(await r.news.offered()).toBe(false)
  expect(changes).toBe(1)
  r.server.state = "pending"
  expect(await r.news.status()).toEqual({ open: true, state: "pending", email: "ivan@example.com" })
})

test("a wrong address is not kept; the key is, even when the answer is lost", async () => {
  const r = rig()
  r.server.ask = "bad"
  expect(await r.news.ask("ivan", "console")).toBe("bad")
  expect(r.kept().email).toBeUndefined()
  const ref = r.kept().ref
  r.server.down = true
  await expect(r.news.ask("ivan@example.com", "console")).rejects.toThrow("no answer")
  expect(r.kept()).toEqual({ ref })
  r.server.down = false
  r.server.ask = "recent"
  expect(await r.news.ask("ivan@example.com", "console")).toBe("recent")
  expect(r.said.at(-1)?.ref).toBe(ref)
})

test("unsubscribing keeps the way back; a subscription the server forgot is forgotten here", async () => {
  const r = rig({ ref: "r".repeat(32), email: "ivan@example.com" })
  await r.news.switch(false)
  expect(r.said).toEqual([{ op: "news_switch", ref: "r".repeat(32), on: false }])
  expect(r.kept().email).toBe("ivan@example.com")
  r.server.change = "gone"
  await r.news.switch(true)
  expect(r.kept()).toEqual({ closed: true })
  expect((await r.news.status()).email).toBeNull()
})

test("the file is the owner's only", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "buff-news-"))
  try {
    const store = fileStore(dir)
    expect(await store.get()).toEqual({})
    await store.set({ closed: true })
    expect(JSON.parse(await readFile(path.join(dir, "news.json"), "utf8"))).toEqual({ closed: true })
    if (process.platform !== "win32") expect((await stat(path.join(dir, "news.json"))).mode & 0o777).toBe(0o600)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a cloud machine and one on an installation's models are not offered letters", () => {
  expect(managed({})).toBe(false)
  expect(managed({ BUFF_CLOUD: "1" })).toBe(true)
  expect(managed({ BUFF_USAGE_URL: "http://gate/usage" })).toBe(true)
})

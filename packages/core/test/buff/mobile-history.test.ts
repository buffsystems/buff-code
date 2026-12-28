// #1296: the chat read for the phone straight from the database. The same page the server gives, but
// a file is its name, type and size, and a tool's output is its beginning.
import { describe, expect } from "bun:test"
import { AbsolutePath } from "@opencode/core/schema"
import { Database } from "@opencode/core/database/database"
import { ProjectTable } from "@opencode/core/project/sql"
import { SessionMessageTable, SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Project } from "@opencode/schema/project"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { CLIP } from "../../src/buff/mobile/clip"
import { historyOf } from "../../src/buff/mobile/history"
import { withoutBytes } from "../../src/buff/mobile/message-files"
import { testEffect } from "../lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, SessionStore.node])))
const project = Project.ID.make("history-project")
const chat = Session.ID.make("ses_history")
const other = Session.ID.make("ses_history_other")
const encode = Schema.encodeSync(SessionMessage.Info)
type Data = (typeof SessionMessageTable.$inferInsert)["data"]

const model3d = Buffer.alloc(300_000, 7).toString("base64")
const user = (n: number, files?: unknown[]) => ({ text: `вопрос ${n}`, time: { created: n }, ...(files ? { files } : {}) }) as Data
const answer = (n: number, output: string) =>
  ({
    agent: "build",
    model: { id: "m", providerID: "p" },
    time: { created: n, completed: n },
    content: [
      { type: "text", text: "ответ ".repeat(20_000) },
      {
        type: "tool",
        id: `call_${n}`,
        name: "bash",
        state: { status: "completed", input: { command: "ls" }, content: [{ type: "text", text: output }] },
        time: { created: n, completed: n },
      },
    ],
  }) as unknown as Data

const fill = Effect.gen(function* () {
  const db = (yield* Database.Service).db
  yield* db.insert(ProjectTable).values({ id: project, worktree: AbsolutePath.make("/h"), name: "h", sandboxes: [] }).run().pipe(Effect.orDie)
  yield* db
    .insert(SessionTable)
    .values([chat, other].map((id) => ({ id, project_id: project, slug: id, directory: "/h", version: "test" })))
    .run()
    .pipe(Effect.orDie)
  const rows = Array.from({ length: 11 }, (_, i) => {
    const n = i + 1
    const data =
      n % 2 === 0
        ? answer(n, n === 4 ? "x".repeat(CLIP + 500) : "ok")
        : user(n, n === 5 ? [
            { mime: "model/step", name: "housing.step", data: model3d, source: { type: "inline" } },
            { mime: "text/plain", name: "paste", data: "YWI=", source: { type: "inline" }, mention: { text: "[Text 1]", start: 0, end: 8 } },
          ] : undefined)
    return { id: SessionMessage.ID.make(`msg_h${String(n).padStart(2, "0")}`), session_id: chat, type: (n % 2 ? "user" : "assistant") as SessionMessage.Type, seq: n, data, time_created: n, time_updated: n }
  })
  yield* db.insert(SessionMessageTable).values(rows).run().pipe(Effect.orDie)
  return db
})
const ids = (page: { data: unknown[] }) => page.data.map((m) => (m as { id: string }).id)

describe("the chat from the database", () => {
  it.effect("the server's page, both orders, and pages on to the end and back", () =>
    Effect.gen(function* () {
      const history = historyOf(yield* fill)
      const store = yield* SessionStore.Service
      for (const order of ["asc", "desc"] as const) {
        const whole = yield* store.messages({ sessionID: chat, order })
        const seen: string[] = []
        const pages: string[][] = []
        let page = yield* Effect.promise(() => history.page(chat, { limit: 4, order }))
        let back = page.cursor.previous
        while (page.data.length) {
          pages.push(ids(page))
          seen.push(...ids(page))
          back = page.cursor.previous
          const cursor = page.cursor.next!
          page = yield* Effect.promise(() => history.page(chat, { limit: 4, cursor }))
        }
        expect(page.cursor).toEqual({})
        expect(seen).toEqual(whole.map((m) => m.id))
        // The page before the last one, by the last one's cursor.
        expect(ids(yield* Effect.promise(() => history.page(chat, { limit: 4, cursor: back })))).toEqual(pages.at(-2)!)
      }
    }),
  )

  it.effect("a message is the server's own, its files by size and a tool's output by its beginning", () =>
    Effect.gen(function* () {
      const history = historyOf(yield* fill)
      const store = yield* SessionStore.Service
      const server = (yield* store.messages({ sessionID: chat, order: "asc" })).map((m) => JSON.parse(JSON.stringify(encode(m))))
      const { data } = yield* Effect.promise(() => history.page(chat, { limit: 50, order: "asc" }))
      const mine = data as any[]
      for (const [i, message] of server.entries())
        if (i !== 3) expect(mine[i]).toEqual(withoutBytes(message))
      expect(mine[4].files[0]).toMatchObject({ name: "housing.step", mime: "model/step", size: 300_000, withheld: true })
      expect(JSON.stringify(mine[4]).length).toBeLessThan(1_000)
      // One character past the phone's limit, so the cut is seen; the answer's text is whole.
      expect(mine[3].content[1].state.content[0].text).toHaveLength(CLIP + 1)
      expect(mine[3].content[0]).toEqual(server[3].content[0])
    }),
  )

  it.effect("the message opened by itself is whole, with its files", () =>
    Effect.gen(function* () {
      const history = historyOf(yield* fill)
      const store = yield* SessionStore.Service
      for (const id of ["msg_h04", "msg_h05"]) {
        const found = yield* store.message(SessionMessage.ID.make(id))
        const whole = JSON.parse(JSON.stringify(encode(found!.message)))
        expect(yield* Effect.promise(() => history.message(chat, id))).toEqual(whole)
      }
    }),
  )

  it.effect("the whole chat for a public link: in order, tools' output in full, files without their bytes", () =>
    Effect.gen(function* () {
      const history = historyOf(yield* fill)
      const store = yield* SessionStore.Service
      const server = (yield* store.messages({ sessionID: chat, order: "asc" })).map((m) => JSON.parse(JSON.stringify(encode(m))))
      // The phone's page of the same chat is cut; the link's is not, whichever was read first.
      yield* Effect.promise(() => history.page(chat, { limit: 50 }))
      const whole = yield* Effect.promise(() => history.whole(chat))
      expect(whole).toEqual(server.map((m) => withoutBytes(m)))
      expect(yield* Effect.promise(() => history.whole(other))).toEqual([])
    }),
  )

  it.effect("a changed message is read anew, even twice in one millisecond", () =>
    Effect.gen(function* () {
      const db = yield* fill
      const history = historyOf(db)
      const text = () => Effect.promise(() => history.page(chat, { limit: 1, order: "desc" })).pipe(Effect.map((p) => (p.data[0] as { text: string }).text))
      const last = SessionMessage.ID.make("msg_h11")
      const write = (mark: string, at: number) =>
        db
          .update(SessionMessageTable)
          .set({ data: { text: mark.repeat(70_000), time: { created: 11 } } as Data, time_updated: at })
          .where(eq(SessionMessageTable.id, last))
          .run()
          .pipe(Effect.orDie)
      yield* write("a", 20)
      expect((yield* text())[0]).toBe("a")
      yield* write("b", 30)
      expect((yield* text())[0]).toBe("b")
      const now = Date.now()
      yield* write("c", now)
      expect((yield* text())[0]).toBe("c")
      yield* write("d", now)
      expect((yield* text())[0]).toBe("d")
    }),
  )

  it.effect("a removed message is gone from the page; a chat or message that is not there is refused", () =>
    Effect.gen(function* () {
      const db = yield* fill
      const history = historyOf(db)
      yield* Effect.promise(() => history.page(chat, { limit: 50 }))
      yield* db.delete(SessionMessageTable).where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_h05"))).run().pipe(Effect.orDie)
      expect(ids(yield* Effect.promise(() => history.page(chat, { limit: 50 })))).not.toContain("msg_h05")
      const refused = (read: () => Promise<unknown>) => Effect.promise(() => read().then(() => "read", (e: Error) => e.message))
      expect(yield* refused(() => history.page("ses_none", { limit: 5 }))).toMatch(/Session not found/)
      expect(yield* refused(() => history.message(chat, "msg_h05"))).toMatch(/Message not found/)
      expect(yield* refused(() => history.message(other, "msg_h04"))).toMatch(/Message not found/)
      expect(yield* Effect.promise(() => history.page(other, { limit: 5 }))).toEqual({ data: [], cursor: {} })
    }),
  )
})

// autonomous-dev/cloud-front#1198: чат, который идёт за диалогом Claude Code, — на настоящем движке:
// новое из файла диалога дописывается в чат, «работает» — по записи Claude Code о своём процессе,
// ветка и чат, продолженный в Buff Code, живут своей жизнью.
import { describe, expect } from "bun:test"
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Agent } from "@opencode/schema/agent"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Project } from "@opencode/core/project"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionSchema } from "@opencode/core/session/schema"
import { BuffClaudeMirror } from "../../../src/buff/claude-mirror-service"
import { promptLocationNode } from "../../fixture/prompt-location"
import { testEffect } from "../../lib/effect"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, Project.node, Session.node, BuffClaudeMirror.node]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      LocationServiceMap.node.replace(promptLocationNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
    ],
  ),
)

const line = (value: object) => JSON.stringify(value) + "\n"
const said = (uuid: string, parent: string | null, text: string, at: string, cwd: string) =>
  line({ type: "user", uuid, parentUuid: parent, timestamp: at, cwd, message: { role: "user", content: text } })
const answered = (uuid: string, parent: string, id: string, content: object[], at: string) =>
  line({ type: "assistant", uuid, parentUuid: parent, timestamp: at, message: { id, role: "assistant", model: "claude-test", content } })
const result = (uuid: string, parent: string, call: string, text: string, at: string) =>
  line({
    type: "user",
    uuid,
    parentUuid: parent,
    timestamp: at,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: text }] },
  })

/** Дом Claude Code с одним диалогом из одного законченного хода. */
const claudeHome = (session: string) =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "claude-mirror-")))
    const was = process.env.CLAUDE_CONFIG_DIR
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = was
        await rm(root, { recursive: true, force: true })
      }),
    )
    const home = path.join(root, ".claude")
    const work = path.join(root, "work")
    process.env.CLAUDE_CONFIG_DIR = home
    const file = path.join(home, "projects", "-work", `${session}.jsonl`)
    yield* Effect.promise(async () => {
      await mkdir(path.dirname(file), { recursive: true })
      await mkdir(path.join(home, "sessions"), { recursive: true })
      await mkdir(work, { recursive: true })
      await writeFile(
        file,
        said("u1", null, "Why does the build fail?", "2026-12-21T10:00:00Z", work) +
          answered("a1", "u1", "m1", [{ type: "text", text: "DATABASE_URL is missing in CI." }], "2026-12-21T10:00:05Z"),
      )
    })
    const status = (state: "busy" | "waiting" | "idle") =>
      Effect.promise(() =>
        writeFile(
          path.join(home, "sessions", `${process.pid}.json`),
          JSON.stringify({ pid: process.pid, sessionId: session, status: state }),
        ),
      )
    return { file, status, append: (text: string) => Effect.promise(() => appendFile(file, text)) }
  })

const shape = (messages: readonly { id: string; type: string }[]) => messages.map((m) => m.type)

describe("чат идёт за диалогом Claude Code (#1198)", () => {
  it.live("новое из диалога дописывается; «работает» — пока Claude Code ведёт ход; ветка и продолженный чат — сами по себе", () =>
    Effect.gen(function* () {
      const claude = yield* claudeHome("dialog-1")
      const mirror = yield* BuffClaudeMirror.Service
      const sessions = yield* Session.Service
      const bus = yield* Bus.Service
      const messages = (id: string) => sessions.messages({ sessionID: SessionSchema.ID.make(id), order: "asc" })

      const opened = yield* Effect.promise(() => mirror.open("dialog-1"))
      expect(opened).toMatchObject({ brought: true, model: "claude-test" })
      const chat = opened!.sessionID
      const first = yield* messages(chat)
      // #1233: принесённый диалог весь прочитан; ответ, пришедший потом, — один новый.
      const unread = Effect.map(sessions.get(SessionSchema.ID.make(chat)), (info) => info.unread)
      expect(yield* unread).toBeUndefined()
      expect(shape(first)).toEqual(["user", "assistant", "idle"])
      expect(yield* Effect.promise(() => mirror.follows(chat))).toEqual({ busy: false })
      // Открыть ту же сессию ещё раз — тот же чат, а не второй.
      expect(yield* Effect.promise(() => mirror.open("dialog-1"))).toEqual({ sessionID: chat, brought: false })

      // Человек написал в Claude Code дальше: ход идёт.
      yield* claude.status("busy")
      yield* claude.append(
        said("u2", "a1", "Add a pre-commit check", "2026-12-21T10:05:00Z", "/work") +
          answered("a2", "u2", "m2", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }], "2026-12-21T10:05:02Z"),
      )
      expect(yield* Effect.promise(() => mirror.follows(chat))).toEqual({ busy: true })
      expect(yield* Effect.promise(() => mirror.working())).toEqual(new Map([[chat, "busy"]]))
      expect(yield* unread).toBeUndefined()
      const going = yield* messages(chat)
      expect(shape(going)).toEqual(["user", "assistant", "idle", "user", "assistant"])
      // Прежние сообщения — те же строки: клиент, сливающий по номеру, не увидит дублей.
      expect(going.slice(0, 3).map((m) => m.id)).toEqual(first.map((m) => m.id))
      const running = going[4]!
      expect(running.type === "assistant" && running.content[0]).toMatchObject({ type: "tool", state: { status: "running" } })

      // Claude Code спросил разрешение (#1232): ход не закончен, вызов ещё идёт, а чат ждёт человека.
      yield* claude.status("waiting")
      expect(yield* Effect.promise(() => mirror.follows(chat))).toEqual({ busy: true, waiting: true })
      expect(yield* Effect.promise(() => mirror.working())).toEqual(new Map([[chat, "waiting"]]))
      const asking = (yield* messages(chat))[4]!
      expect(asking.type === "assistant" && asking.content[0]).toMatchObject({ type: "tool", state: { status: "running" } })
      expect(yield* Effect.promise(() => mirror.follows(chat))).toEqual({ busy: true, waiting: true })

      // Ход кончился: результат инструмента, ответ, Claude Code ждёт.
      yield* claude.append(
        result("r1", "a2", "t1", "hooks/", "2026-12-21T10:05:03Z") +
          answered("a3", "r1", "m3", [{ type: "text", text: "Added the check." }], "2026-12-21T10:05:09Z"),
      )
      yield* claude.status("idle")
      expect(yield* Effect.promise(() => mirror.follows(chat))).toEqual({ busy: false })
      expect(yield* Effect.promise(() => mirror.working())).toEqual(new Map())
      expect(yield* unread).toBe(1)
      yield* Effect.promise(() => mirror.follows(chat))
      expect(yield* unread).toBe(1)
      const done = yield* messages(chat)
      expect(shape(done)).toEqual(["user", "assistant", "idle", "user", "assistant", "assistant", "idle"])
      // Ответ с вызовом — та же строка, теперь с результатом.
      expect(done[4]!.id).toBe(running.id)
      const finished = done[4]!
      expect(finished.type === "assistant" && finished.content[0]).toMatchObject({ type: "tool", state: { status: "completed" } })
      // Продолжить диалог Claude Code сможет с последнего ответа: отметка — на нём, и только на нём.
      const marked = done.flatMap((m) => (m.type === "assistant" && m.providerState ? [m.providerState] : []))
      expect(marked).toEqual([{ session: "dialog-1", uuid: "a3" }])

      // Ветка — обычный чат Buff Code: её продолжают здесь.
      const branch = yield* sessions.fork({ sessionID: SessionSchema.ID.make(chat) })
      expect(yield* Effect.promise(() => mirror.follows(branch.id))).toBeUndefined()

      // В чат написали из Buff Code — он больше не идёт за диалогом, а «открыть сессию» приносит новый.
      yield* bus.publish(SessionEvent.Synthetic, {
        sessionID: SessionSchema.ID.make(chat),
        text: "written from Buff Code",
      })
      yield* claude.append(said("u3", "a3", "And one more thing", "2026-12-21T10:06:00Z", "/work"))
      expect(yield* Effect.promise(() => mirror.follows(chat))).toBeUndefined()
      expect((yield* messages(chat)).some((m) => m.type === "user" && m.text === "And one more thing")).toBe(false)
      const again = yield* Effect.promise(() => mirror.open("dialog-1"))
      expect(again).toMatchObject({ brought: true })
      expect(again!.sessionID).not.toBe(chat)
    }),
  )

  it.live("служба следит сама: запись в файл диалога доходит до слушателей без вопросов о чате", () =>
    Effect.gen(function* () {
      const claude = yield* claudeHome("dialog-2")
      const mirror = yield* BuffClaudeMirror.Service
      const sessions = yield* Session.Service
      const bus = yield* Bus.Service
      const opened = yield* Effect.promise(() => mirror.open("dialog-2"))
      const chat = opened!.sessionID
      yield* Effect.promise(() => mirror.follows(chat))
      // Смена агента (как и модели, папки) пишет в чат свою строку: это не разговор, чат идёт дальше.
      yield* bus.publish(SessionEvent.AgentSelected, { sessionID: SessionSchema.ID.make(chat), agent: Agent.ID.make("plan") })
      const told: BuffClaudeMirror.Change[] = []
      const stop = mirror.watch((change) => told.push(change))
      yield* Effect.addFinalizer(() => Effect.sync(stop))
      yield* mirror.start

      yield* claude.status("busy")
      yield* claude.append(said("u2", "a1", "Go on", "2026-12-21T10:05:00Z", "/work"))
      yield* Effect.promise(async () => {
        for (let i = 0; i < 200 && !told.some((change) => change.busy); i++) await Bun.sleep(25)
      })
      expect(told.at(-1)).toEqual({ sessionID: chat, busy: true })
      const messages = yield* sessions.messages({ sessionID: SessionSchema.ID.make(chat), order: "asc" })
      expect(messages.at(-1)).toMatchObject({ type: "user", text: "Go on" })
      expect(shape(messages)).toEqual(["user", "assistant", "idle", "agent-switched", "user"])

      // Встал на вопросе и пошёл дальше после ответа (#1232): в файл диалога при этом ничего не пишется.
      for (const state of ["waiting", "busy"] as const) {
        yield* claude.status(state)
        const now = state === "waiting" ? true : undefined
        yield* Effect.promise(async () => {
          for (let i = 0; i < 200 && told.at(-1)?.waiting !== now; i++) await Bun.sleep(25)
        })
        expect(told.at(-1)).toEqual({ sessionID: chat, busy: true, ...(now ? { waiting: now } : {}) })
      }

      // Ответ человека, пока чат открыт (#1287): вопрос первой заметила сверка чата, а не слежение.
      yield* claude.status("waiting")
      expect(yield* Effect.promise(() => mirror.follows(chat))).toEqual({ busy: true, waiting: true })
      yield* claude.status("busy")
      yield* Effect.promise(async () => {
        for (let i = 0; i < 80 && told.at(-1)?.waiting; i++) await Bun.sleep(25)
      })
      expect(told.at(-1)).toEqual({ sessionID: chat, busy: true })

      // Claude Code закончил, не написав больше ничего (ход остановили): статус один доходит тоже.
      yield* claude.status("idle")
      yield* Effect.promise(async () => {
        for (let i = 0; i < 200 && told.at(-1)?.busy; i++) await Bun.sleep(25)
      })
      expect(told.at(-1)).toEqual({ sessionID: chat, busy: false })
    }),
  )
})

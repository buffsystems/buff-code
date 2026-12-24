// autonomous-dev/cloud-front#1253: чат, который Buff Code сам ведёт через Claude Code, — не чужой диалог:
// импорт его не приносит, а копии, принесённые раньше, уходят в архив — кроме тех, в которые написали.
import { describe, expect } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { KV } from "@opencode/core/kv"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionSchema } from "@opencode/core/session/schema"
import { SessionMessageTable } from "@opencode/core/session/sql"
import { BuffClaudeMirror } from "../../../src/buff/claude-mirror-service"
import { ClaudeOwn } from "../../../src/buff/claude/own"
import { BuffHarnessImportService } from "../../../src/buff/harness-import-service"
import { promptLocationNode } from "../../fixture/prompt-location"
import { testEffect } from "../../lib/effect"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      KV.node,
      Global.node,
      Project.node,
      Session.node,
      BuffHarnessImportService.node,
      BuffClaudeMirror.node,
    ]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      LocationServiceMap.node.replace(promptLocationNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
    ],
  ),
)

const line = (value: object) => JSON.stringify(value) + "\n"

/** Дом Claude Code с диалогами `names`, каждый из одного хода. */
const claudeHome = (names: readonly string[]) =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "claude-copies-")))
    const was = process.env.CLAUDE_CONFIG_DIR
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = was
        await rm(root, { recursive: true, force: true })
      }),
    )
    const work = path.join(root, "work")
    process.env.CLAUDE_CONFIG_DIR = path.join(root, ".claude")
    yield* Effect.promise(async () => {
      await mkdir(path.join(root, ".claude", "projects", "-work"), { recursive: true })
      await mkdir(work, { recursive: true })
      for (const name of names)
        await writeFile(
          path.join(root, ".claude", "projects", "-work", `${name}.jsonl`),
          line({
            type: "user",
            uuid: "u1",
            parentUuid: null,
            timestamp: "2026-12-21T10:00:00Z",
            cwd: work,
            message: { role: "user", content: `Question of ${name}` },
          }) +
            line({
              type: "assistant",
              uuid: "a1",
              parentUuid: "u1",
              timestamp: "2026-12-21T10:00:05Z",
              message: { id: "m1", role: "assistant", model: "claude-test", content: [{ type: "text", text: "Answer." }] },
            }),
        )
    })
    return AbsolutePath.make(work)
  })

/** Чат Buff Code, ответ в котором дал Claude Code: сессия `claude`, хозяин отметки — `owner` или сам чат. */
const led = (directory: AbsolutePath, claude: string, owner?: string) =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const { db } = yield* Database.Service
    const chat = yield* sessions.create({ location: { directory } })
    yield* db
      .insert(SessionMessageTable)
      .values({
        id: SessionMessage.ID.create(),
        session_id: chat.id,
        type: "assistant",
        seq: 1000,
        time_created: Date.now(),
        data: {
          agent: "build",
          model: { providerID: "claude-code", id: "claude-test" },
          content: [{ type: "text", text: "Answer." }],
          finish: "stop",
          providerState: { session: claude, uuid: "a1", owner: owner ?? chat.id },
          time: { created: Date.now(), completed: Date.now() },
        } as never,
      })
      .run()
      .pipe(Effect.orDie)
    return chat.id as string
  })

const machine = { scope: "machine" as const }

describe("чаты, которые Buff Code вёл через Claude Code (#1253)", () => {
  it.live("импорт: свои чаты — «уже есть» и не переносятся, чужие и сессия, известная лишь по ветке, — переносятся", () =>
    Effect.gen(function* () {
      const work = yield* claudeHome(["import-own", "import-started", "import-foreign", "import-forked"])
      const service = yield* BuffHarnessImportService.Service
      const kv = yield* KV.Service
      yield* led(work, "import-own")
      // Ответа ещё нет (или он не дошёл) — о сессии знает только запись движка.
      yield* ClaudeOwn.remember(kv, "import-started", "ses_started")
      // Ветка несёт отметки исходного чата: сама она сессию import-forked не вела.
      yield* led(work, "import-forked", "ses_elsewhere")

      const offer = yield* Effect.promise(() => service.scan(machine))
      const items = offer.groups.find((group) => group.kind === "chats")!.items.flatMap((item) => item.children ?? [])
      const states = Object.fromEntries(items.map((item) => [item.name, item.state]))
      expect(states).toEqual({
        "Question of import-own": "exists",
        "Question of import-started": "exists",
        "Question of import-foreign": undefined,
        "Question of import-forked": undefined,
      })
      const result = yield* Effect.promise(() => service.apply(machine, items.map((item) => item.key)))
      expect(result.chats).toMatchObject({ total: 2, already: 2 })
      yield* Effect.promise(async () => {
        for (let i = 0; i < 400 && (await service.chats())?.state === "running"; i++) await Bun.sleep(25)
      })
      expect(yield* Effect.promise(() => service.chats())).toMatchObject({ state: "done", moved: 2, already: 2 })
    }),
  )

  it.live("копии уходят в архив один раз; исходный чат, продолженная копия и копия без исходного чата остаются", () =>
    Effect.gen(function* () {
      const names = ["copy-plain", "copy-followed", "copy-written", "copy-orphan", "copy-foreign"]
      const work = yield* claudeHome(names)
      const mirror = yield* BuffClaudeMirror.Service
      const sessions = yield* Session.Service
      const bus = yield* Bus.Service
      const kv = yield* KV.Service
      const copies: Record<string, string> = {}
      for (const name of names) copies[name] = (yield* Effect.promise(() => mirror.open(name)))!.sessionID
      for (const name of ["copy-plain", "copy-followed", "copy-written"]) yield* led(work, name)
      // Исходный чат удалён: копия — единственное, что есть у человека.
      yield* ClaudeOwn.remember(kv, "copy-orphan", "ses_deleted")
      yield* Effect.promise(() => mirror.follows(copies["copy-followed"]!))
      yield* bus.publish(SessionEvent.Synthetic, {
        sessionID: SessionSchema.ID.make(copies["copy-written"]!),
        text: "written from Buff Code",
      })

      // Не вышло убрать — в следующий раз ещё раз.
      yield* Effect.promise(() => mirror.tidy(() => Promise.reject(new Error("not ready"))).catch(() => undefined))
      const away: string[] = []
      const archive = async (chat: string) => void away.push(chat)
      yield* Effect.promise(() => mirror.tidy(archive))
      expect(away.toSorted()).toEqual([copies["copy-plain"]!, copies["copy-followed"]!].toSorted())
      // Убранная копия за диалогом больше не идёт: ни строк, ни уведомлений от неё.
      expect(yield* Effect.promise(() => mirror.follows(copies["copy-plain"]!))).toBeUndefined()
      expect(yield* Effect.promise(() => mirror.follows(copies["copy-foreign"]!))).toEqual({ busy: false })
      // И она цела: из архива её можно вернуть.
      expect((yield* sessions.messages({ sessionID: SessionSchema.ID.make(copies["copy-plain"]!) })).length).toBe(3)

      yield* led(work, "copy-foreign")
      yield* Effect.promise(() => mirror.tidy(archive))
      expect(away).toHaveLength(2)
    }),
  )
})

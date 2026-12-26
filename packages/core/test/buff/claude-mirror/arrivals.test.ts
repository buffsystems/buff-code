// autonomous-dev/cloud-front#1254: диалог, начатый в Claude Code, сам становится чатом, а его папка —
// проектом; у того, кто согласился на перенос, и только начатое после этого.
import { describe, expect } from "bun:test"
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect, Scope, Exit } from "effect"
import { Event } from "@opencode/schema/project"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { KV } from "@opencode/core/kv"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Project } from "@opencode/core/project"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionSchema } from "@opencode/core/session/schema"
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
const machine = { scope: "machine" as const }

const claudeHome = Effect.gen(function* () {
  const root = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "claude-arrivals-")))
  const was = process.env.CLAUDE_CONFIG_DIR
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = was
      await rm(root, { recursive: true, force: true })
    }),
  )
  const home = path.join(root, ".claude")
  process.env.CLAUDE_CONFIG_DIR = home
  yield* Effect.promise(async () => {
    await mkdir(path.join(home, "projects"), { recursive: true })
    await mkdir(path.join(home, "sessions"), { recursive: true })
  })
  const file = (folder: string, dialog: string) => path.join(home, "projects", `-${folder}`, `${dialog}.jsonl`)
  return {
    folder: (name: string) => path.join(root, name),
    file,
    /** Диалог открыт в папке `folder`, но ничего не написано. */
    opened: (folder: string, dialog: string) =>
      Effect.promise(async () => {
        await mkdir(path.join(root, folder), { recursive: true })
        await mkdir(path.dirname(file(folder, dialog)), { recursive: true })
        await writeFile(file(folder, dialog), line({ type: "mode", mode: "normal", sessionId: dialog }))
      }),
    /** Человек написал первое сообщение. */
    asked: (folder: string, dialog: string, extra: { at?: number; entrypoint?: string } = {}) =>
      Effect.promise(() =>
        appendFile(
          file(folder, dialog),
          line({
            type: "user",
            uuid: "u1",
            parentUuid: null,
            timestamp: new Date(extra.at ?? Date.now()).toISOString(),
            cwd: path.join(root, folder),
            entrypoint: extra.entrypoint ?? "cli",
            message: { role: "user", content: `Question of ${dialog}` },
          }),
        ),
      ),
  }
})

const titles = Effect.gen(function* () {
  const sessions = yield* Session.Service
  return (yield* sessions.list({})).data.map((item) => item.title)
})
const appears = (title: string) =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    for (let i = 0; i < 200; i++) {
      const found = (yield* sessions.list({})).data.find((item) => item.title === title)
      if (found) return found
      yield* Effect.promise(() => Bun.sleep(25))
    }
    throw new Error(`${title} did not appear`)
  })

describe("новые диалоги Claude Code (#1254)", () => {
  it.live("новая папка и новый диалог появляются сами; старое, скрипты, свои чаты и удалённое — нет", () =>
    Effect.gen(function* () {
      const claude = yield* claudeHome
      const mirror = yield* BuffClaudeMirror.Service
      const imports = yield* BuffHarnessImportService.Service
      const sessions = yield* Session.Service
      const projects = yield* Project.Service
      const bus = yield* Bus.Service
      const kv = yield* KV.Service
      yield* claude.opened("old", "arr-old")
      yield* claude.asked("old", "arr-old", { at: Date.now() - 60_000 })
      yield* Effect.promise(() => imports.apply(machine, []))
      const told: string[] = []
      yield* bus.listen((event) =>
        Effect.sync(() => {
          if (event.type === Event.Updated.type) told.push((event.data as Project.Info).canonical)
        }),
      )
      const service = yield* Scope.make()
      yield* mirror.start.pipe(Scope.provide(service))

      // Папки Claude Code ещё не видел: каталог, пустой диалог, потом первое сообщение.
      yield* claude.opened("fresh", "arr-new")
      yield* Effect.promise(() => Bun.sleep(400))
      expect(yield* titles).toEqual([])
      yield* claude.asked("fresh", "arr-new")
      const chat = yield* appears("Question of arr-new")
      const project = (yield* projects.list()).find((item) => item.id === chat.projectID)
      expect(project?.canonical as string).toBe(claude.folder("fresh"))
      yield* Effect.promise(() => Bun.sleep(100))
      expect(told).toContain(claude.folder("fresh"))
      // Чат идёт за диалогом, как принесённый импортом.
      expect(yield* Effect.promise(() => mirror.follows(chat.id))).toEqual({ busy: false })

      // В известной папке: программа, чат самого Buff Code, продолженный старый — и обычный диалог последним.
      yield* ClaudeOwn.remember(kv, "arr-own", "ses_own")
      for (const dialog of ["arr-script", "arr-own", "arr-second"]) yield* claude.opened("fresh", dialog)
      yield* claude.asked("fresh", "arr-script", { entrypoint: "sdk-cli" })
      yield* claude.asked("fresh", "arr-own")
      yield* claude.asked("old", "arr-old", { at: Date.now() })
      yield* Effect.promise(() => Bun.sleep(100))
      yield* claude.asked("fresh", "arr-second")
      yield* appears("Question of arr-second")
      expect((yield* titles).toSorted()).toEqual(["Question of arr-new", "Question of arr-second"])

      // Удалённый чат не возвращается, хотя диалог продолжается.
      yield* sessions.remove(SessionSchema.ID.make(chat.id))
      yield* claude.asked("fresh", "arr-new")
      yield* Effect.promise(() => Bun.sleep(500))
      expect(yield* titles).toEqual(["Question of arr-second"])

      // Начатое, пока службы не было, приносится при её запуске — один раз.
      yield* Scope.close(service, Exit.void)
      yield* claude.opened("later", "arr-later")
      yield* claude.asked("later", "arr-later")
      yield* Effect.promise(() => Bun.sleep(400))
      expect(yield* titles).toEqual(["Question of arr-second"])
      yield* mirror.start
      yield* appears("Question of arr-later")
      yield* Effect.promise(() => Bun.sleep(400))
      expect((yield* titles).toSorted()).toEqual(["Question of arr-later", "Question of arr-second"])
    }),
  )

  it.live("без согласия на перенос ничего не появляется; согласился — появляется начатое после", () =>
    Effect.gen(function* () {
      const claude = yield* claudeHome
      const mirror = yield* BuffClaudeMirror.Service
      const imports = yield* BuffHarnessImportService.Service
      const kv = yield* KV.Service
      yield* kv.remove("buff.claudeArrivals")
      yield* Effect.promise(() => imports.decline(machine))
      const before = yield* titles
      yield* mirror.start
      // Открыт до согласия, а первое сообщение — после (#1287): это новый диалог.
      yield* claude.opened("work", "ask-open")
      yield* claude.opened("work", "ask-before")
      yield* claude.asked("work", "ask-before")
      yield* Effect.promise(() => Bun.sleep(600))
      expect(yield* titles).toEqual(before)

      yield* Effect.promise(() => imports.apply(machine, []))
      // Служба узнаёт о согласии не сразу; начатое раньше, чем узнала, она не приносит.
      for (let i = 0; i < 200 && (yield* kv.get("buff.claudeArrivals")) === undefined; i++)
        yield* Effect.promise(() => Bun.sleep(25))
      yield* claude.opened("work", "ask-after")
      yield* claude.asked("work", "ask-after")
      yield* appears("Question of ask-after")
      yield* claude.asked("work", "ask-open")
      yield* appears("Question of ask-open")
      expect(yield* titles).not.toContain("Question of ask-before")
    }),
  )
})

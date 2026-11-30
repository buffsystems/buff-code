// #973: импорт на настоящем движке — архив Claude.ai с проектом: чаты в базе с исходными датами и
// меткой, проект папкой в ~/projects с инструкциями, повтор не дублирует, удаление убирает всё.
import { describe, expect } from "bun:test"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { DateTime, Effect } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Project } from "@opencode/core/project"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { BuffChatImportService } from "../../../src/buff/chat-import-service"
import { ChatImportBuild } from "../../../src/buff/chat-import/index"
import { promptLocationNode } from "../../fixture/prompt-location"
import { testEffect } from "../../lib/effect"
import { makeZip } from "./make-zip"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, Project.node, Session.node, BuffChatImportService.node]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      LocationServiceMap.node.replace(promptLocationNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
    ],
  ),
)

const home = process.env.OPENCODE_TEST_HOME!
const conv = (n: number, project?: string) => ({
  uuid: `k${n}`,
  name: `Чат ${n}`,
  created_at: `2026-0${n}-01T10:00:00Z`,
  updated_at: `2026-0${n}-01T11:00:00Z`,
  ...(project ? { project_uuid: project } : {}),
  chat_messages: [
    { sender: "human", text: `вопрос ${n}`, created_at: `2026-0${n}-01T10:00:00Z` },
    { sender: "assistant", text: `ответ ${n}`, created_at: `2026-0${n}-01T10:01:00Z` },
  ],
})

const until = (get: () => Promise<{ state: string }>) =>
  Effect.promise(async () => {
    for (let i = 0; i < 200; i++) {
      const r = await get()
      if (r.state !== "running") return r
      await Bun.sleep(25)
    }
    throw new Error("import did not finish")
  })

describe("служба импорта (#973)", () => {
  it.live("архив → чаты и проект; повтор пропускает; удаление убирает всё", () =>
    Effect.gen(function* () {
      const imports = yield* BuffChatImportService.Service
      const sessions = yield* Session.Service
      yield* Effect.promise(() => mkdir(home, { recursive: true }))
      const zip = path.join(home, "claude-export.zip")
      yield* Effect.promise(() =>
        writeFile(
          zip,
          makeZip({
            "conversations.json": JSON.stringify([conv(1, "p1"), conv(2)]),
            "projects.json": JSON.stringify([
              {
                uuid: "p1",
                name: "Доклады",
                prompt_template: "Пиши кратко",
                docs: [{ filename: "план.md", content: "тезисы" }],
              },
            ]),
            "memories.json": JSON.stringify([{ conversations_memory: "Живёт в Казани" }]),
          }),
        ),
      )
      // Частями, как с телефона: файл загрузки служба удалит, когда прочитает.
      const bytes = yield* Effect.promise(() => readFile(zip))
      yield* Effect.promise(() =>
        imports.upload({
          id: "up1",
          seq: 0,
          of: 2,
          name: "claude.zip",
          data: bytes.subarray(0, 100).toString("base64"),
        }),
      )
      yield* Effect.promise(() =>
        imports.upload({ id: "up1", seq: 1, of: 2, data: bytes.subarray(100).toString("base64") }),
      )
      const started = yield* Effect.promise(() => imports.start({ upload: "up1" }))
      const done = (yield* until(() => imports.get(started.id))) as Awaited<ReturnType<typeof imports.get>>
      expect(done).toMatchObject({ state: "done", source: "claude", imported: 2, personal: 1, memory: 1 })
      expect(done.projects).toHaveLength(1)
      const project = done.projects[0]!
      expect(project).toMatchObject({ name: "Доклады", created: true, chats: 1 })
      expect(yield* Effect.promise(() => readFile(path.join(project.directory, "AGENTS.md"), "utf8"))).toBe(
        "Пиши кратко\n",
      )
      expect(yield* Effect.promise(() => readFile(path.join(project.directory, "план.md"), "utf8"))).toBe("тезисы")

      // Проект переименовали после импорта — запись говорит его нынешнее имя.
      const projectsService = yield* Project.Service
      yield* projectsService.update({ projectID: project.id as Project.ID, name: "Выступления" })
      expect((yield* Effect.promise(() => imports.get(started.id))).projects[0]).toMatchObject({
        name: "Выступления",
        unnamed: false,
      })

      const all = (yield* sessions.list({})).data.filter(
        (s) => ChatImportBuild.markOf(s.metadata)?.import === started.id,
      )
      expect(all.map((s) => s.title).toSorted()).toEqual(["Чат 1", "Чат 2"])
      const first = all.find((s) => s.title === "Чат 1")!
      expect(String(first.location.directory)).toBe(project.directory)
      // Чат стоит среди чатов человека по своей дате, а не по дате импорта.
      expect(DateTime.toEpochMillis(first.time.updated)).toBe(Date.parse("2026-01-01T11:00:00Z"))
      const messages = yield* sessions.messages({ sessionID: first.id, order: "asc" })
      expect(messages.map((m) => m.type)).toEqual(["user", "assistant"])

      // Тот же архив ещё раз — чатов не прибавилось.
      const again = yield* Effect.promise(() => imports.start({ path: zip }))
      const second = (yield* until(() => imports.get(again.id))) as Awaited<ReturnType<typeof imports.get>>
      expect(second).toMatchObject({ state: "done", imported: 0, skipped: 2 })
      expect(second.projects).toEqual([])

      yield* Effect.promise(() => imports.remove(again.id))
      yield* Effect.promise(() => imports.remove(started.id))
      const left = (yield* sessions.list({})).data.filter((s) => ChatImportBuild.markOf(s.metadata))
      expect(left).toEqual([])
      expect(
        yield* Effect.promise(() =>
          stat(project.directory).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false)
      expect(yield* Effect.promise(() => imports.list())).toEqual([])
    }),
  )
})

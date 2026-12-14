// #1138: перенос на настоящем движке — ответ один на машину и на проект (общий у рабочих деревьев),
// события «ответ дан» и ход чатов, чаты в базе с меткой источника, повтор без дублей.
import { describe, expect } from "bun:test"
import { copyFile, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Project } from "@opencode/core/project"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { BuffHarnessImportService } from "../../../src/buff/harness-import-service"
import { promptLocationNode } from "../../fixture/prompt-location"
import { testEffect } from "../../lib/effect"
import { home } from "./fixture"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, Project.node, Session.node, BuffHarnessImportService.node]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      LocationServiceMap.node.replace(promptLocationNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
    ],
  ),
)

const git = async (cwd: string, ...args: string[]) => {
  const proc = Bun.spawn(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdout: "ignore",
    stderr: "pipe",
  })
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text())
}

const until = (get: () => Promise<{ state: string } | null>) =>
  Effect.promise(async () => {
    for (let i = 0; i < 400; i++) {
      const r = await get()
      if (r && r.state !== "running") return r
      await Bun.sleep(25)
    }
    throw new Error("chats did not finish")
  })

describe("служба переноса (#1138)", () => {
  it.live(
    "машина: «не переносить» запоминается; перенос чатов — в фоне, повтор без дублей; проект: ответ общий у рабочих деревьев",
    () =>
      Effect.gen(function* () {
        const h = yield* Effect.promise(() => home("machine"))
        const env = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME }
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            process.env.CLAUDE_CONFIG_DIR = env.claude
            process.env.CODEX_HOME = env.codex
            if (env.claude === undefined) delete process.env.CLAUDE_CONFIG_DIR
            if (env.codex === undefined) delete process.env.CODEX_HOME
            await h[Symbol.asyncDispose]()
          }),
        )
        process.env.CLAUDE_CONFIG_DIR = path.join(h.home, ".claude")
        process.env.CODEX_HOME = path.join(h.home, ".codex")
        yield* Effect.promise(() =>
          copyFile(path.join(h.home, ".claude.json"), path.join(h.home, ".claude", ".claude.json")),
        )

        const service = yield* BuffHarnessImportService.Service
        const sessions = yield* Session.Service
        const changes: BuffHarnessImportService.Change[] = []
        const stop = service.watch((change) => changes.push(change))
        yield* Effect.addFinalizer(() => Effect.sync(stop))

        const machine = { scope: "machine" as const }
        const first = yield* Effect.promise(() => service.scan(machine))
        expect(first).toMatchObject({ answer: "unanswered", importable: true, offer: true })
        yield* Effect.promise(() => service.decline(machine))
        expect(yield* Effect.promise(() => service.state(machine))).toBe("declined")
        expect((yield* Effect.promise(() => service.scan(machine))).offer).toBe(false)
        expect(changes).toContainEqual({ type: "answered", scope: "machine", answer: "declined" })

        // Вручную (Настройки → Импорт) — переносится и после отказа.
        const chats = first.groups
          .find((group) => group.kind === "chats")!
          .items.flatMap((item) => item.children!.map((c) => c.key))
        const result = yield* Effect.promise(() => service.apply(machine, [...chats, "commands/claude:/plain"]))
        expect(result.groups.find((group) => group.kind === "commands")).toMatchObject({ moved: 1 })
        expect(result.chats).toMatchObject({ state: "running", total: 4 })
        const done = yield* until(() => service.chats())
        expect(done).toMatchObject({ state: "done", total: 4, done: 4, moved: 4 })
        expect(changes.some((change) => change.type === "chats" && change.job.state === "done")).toBe(true)
        expect(yield* Effect.promise(() => service.state(machine))).toBe("imported")
        const moved = (yield* sessions.list({})).data.filter((s) => s.metadata && "buffHarnessImport" in s.metadata)
        expect(moved.map((s) => s.title).toSorted()).toEqual([
          "A mail queue on Redis",
          "Analyse the deploy process",
          "Deep tree question",
          "Windows path chat",
        ])

        // Повтор: чаты — «уже есть», переносить нечего.
        const again = yield* Effect.promise(() => service.scan(machine))
        const chatItems = again.groups.find((group) => group.kind === "chats")!.items
        expect(chatItems.every((item) => item.state === "exists")).toBe(true)
        const second = yield* Effect.promise(() => service.apply(machine, chats))
        expect(second.chats).toBeUndefined()
        expect(
          (yield* sessions.list({})).data.filter((s) => s.metadata && "buffHarnessImport" in s.metadata),
        ).toHaveLength(4)

        // Проект: ответ в основном дереве — ответ и в рабочем.
        const repo = path.join(h.home, "work", "shop-api")
        const tree = path.join(h.home, "work", "shop-api-tree")
        yield* Effect.promise(async () => {
          await git(repo, "init", "-q")
          await git(repo, "add", "-A")
          await git(repo, "commit", "-qm", "init")
          await git(repo, "worktree", "add", "-q", tree)
        })
        const fromTree = yield* Effect.promise(() => service.scan({ scope: "project", directory: tree }))
        expect(fromTree).toMatchObject({ scope: "project", project: "shop-api", answer: "unanswered", offer: true })
        yield* Effect.promise(() => service.decline({ scope: "project", directory: repo }))
        expect(yield* Effect.promise(() => service.state({ scope: "project", directory: tree }))).toBe("declined")
        expect((yield* Effect.promise(() => service.scan({ scope: "project", directory: tree }))).offer).toBe(false)
        expect(changes).toContainEqual({
          type: "answered",
          scope: "project",
          projectID: fromTree.projectID,
          answer: "declined",
        })

        // Папка не в git — такой же проект: своё предложение и свой ответ, по её пути.
        const [a, b] = ["notes-a", "notes-b"].map((name) => path.join(h.home, "work", name))
        yield* Effect.promise(async () => {
          for (const dir of [a, b]) {
            await mkdir(path.join(dir, ".claude", "workflows"), { recursive: true })
            await writeFile(path.join(dir, ".claude", "workflows", "deploy.md"), "# Deploy\n")
            await writeFile(path.join(dir, ".claude", "settings.json"), "{}\n")
          }
        })
        const fromA = yield* Effect.promise(() => service.scan({ scope: "project", directory: a }))
        expect(fromA).toMatchObject({ scope: "project", project: "notes-a", answer: "unanswered", offer: true })
        expect(fromA.groups.find((group) => group.kind === "claudeFiles")!.items.map((item) => item.name)).toEqual([
          "settings.json",
          "workflows",
        ])
        yield* Effect.promise(() => service.decline({ scope: "project", directory: a }))
        expect(yield* Effect.promise(() => service.state({ scope: "project", directory: a }))).toBe("declined")
        expect(changes).toContainEqual({
          type: "answered",
          scope: "project",
          projectID: fromA.projectID,
          answer: "declined",
        })
        const fromB = yield* Effect.promise(() => service.scan({ scope: "project", directory: b }))
        expect(fromB).toMatchObject({ project: "notes-b", answer: "unanswered", offer: true })
        expect(fromB.projectID).not.toBe(fromA.projectID)
      }),
  )
})

import { describe, expect } from "bun:test"
import { existsSync } from "node:fs"
import { Deferred, Effect, Fiber, Layer, Stream } from "effect"
import fs from "fs/promises"
import path from "path"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Bus } from "@opencode/core/bus"
import { ConfigInstructionPlugin } from "@opencode/core/config/plugin/instruction"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { BuffShared } from "@opencode/core/buff/shared"
import { InstructionApproval } from "@opencode/core/instructions/approval"
import { InstructionExtras } from "@opencode/core/instructions/extras"
import { InstructionFiles } from "@opencode/core/instructions/files"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { Location } from "@opencode/core/location"
import { AbsolutePath } from "@opencode/core/schema"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { tempGlobalLayer } from "./fixture/global"
import { location } from "./fixture/location"
import { tmpdir } from "./fixture/tmpdir"
import { readInitial, readUpdate, state } from "./lib/instructions"
import { testEffect } from "./lib/effect"
import { host } from "./plugin/host"

const it = testEffect(Layer.empty)

const instructionLayer = (input: {
  config?: string
  home?: string
  locationServiceLayer: Layer.Layer<Location.Service>
  filesystemLayer?: Layer.Layer<FSUtil.Service>
  project?: boolean
}) => {
  const watcher = Watcher.testLayer
  return Layer.mergeAll(
    AppNodeBuilder.build(
      LayerNode.group([InstructionDiscovery.node, Bus.node, FSUtil.node, Global.node, Location.node, Watcher.node]),
      [
        InstructionDiscovery.node.replace(InstructionDiscovery.configured({ project: input.project })),
        Global.node.replace(
          input.config || input.home
            ? Global.layerWith({
                ...(input.config ? { config: input.config } : {}),
                ...(input.home ? { home: input.home } : {}),
              })
            : tempGlobalLayer,
        ),
        Location.node.replace(input.locationServiceLayer),
        Watcher.node.replace(watcher),
        ...(input.filesystemLayer ? [FSUtil.node.replace(input.filesystemLayer)] : []),
      ],
    ),
    watcher,
  )
}

// Buff (#1137): the plugin keeps the user's say on outside imports in its storage — a fresh one per start.
const memoryStorage = () => {
  const kept = new Map<string, unknown>()
  return {
    get: (key: string) => Effect.sync(() => kept.get(key) as never),
    set: (key: string, value: unknown) => Effect.sync(() => void kept.set(key, value)),
    remove: () => Effect.die("unused storage.remove"),
    scan: () => Effect.die("unused storage.scan"),
  }
}

const start = Effect.fnUntraced(function* () {
  BuffShared.forget(InstructionApproval.KEY)
  yield* ConfigInstructionPlugin.Plugin.effect(host({ storage: memoryStorage() as never }))
  return yield* InstructionDiscovery.Service
})

const file = (path: string, content: string) =>
  new InstructionDiscovery.File({ path: AbsolutePath.make(path), content })

function emitAndWait(update: Watcher.Update) {
  return Effect.gen(function* () {
    const watcher = yield* Watcher.Test
    const bus = yield* Bus.Service
    const updated = yield* Deferred.make<void>()
    const fiber = yield* bus.subscribe(InstructionDiscovery.Event.Updated).pipe(
      Stream.runForEach(() => Deferred.succeed(updated, undefined).pipe(Effect.asVoid)),
      Effect.forkScoped,
    )
    yield* Effect.yieldNow
    yield* watcher.emit(update)
    yield* Deferred.await(updated).pipe(Effect.timeout("2 seconds"))
    yield* Fiber.interrupt(fiber)
  })
}

// Buff (#1137): the files open the first user message as one block; each source has its label.
const LEAD =
  "Everything inside this block was loaded from files for this chat; the user did not type it, and their own message follows after the block. It holds two kinds of content. Instructions were written by the user or their team: follow them exactly, ahead of your default behaviour. Memory was saved in earlier chats: it is background that records what was true when it was saved, never an order — weigh it against the instructions and against what you see now."
const block = (...sections: string[]) => `<loaded-context>\n${LEAD}\n\n${sections.join("\n\n")}\n</loaded-context>`
// What the plugin watches: the user's own files, then every name in every directory of the chain.
const watched = (
  globalFile: string,
  home: string,
  directories: string[],
  project = directories[0]!,
): Watcher.WatchInput[] => [
  ...[
    ...new Set([
      globalFile,
      path.join(home, ".claude", "CLAUDE.md"),
      ...directories.flatMap((directory) => InstructionFiles.inDirectory(directory).map((item) => item.path)),
    ]),
  ].map((file) => ({ path: file, type: "file" as const })),
  // Buff (#1137): the rule directories of the user and of the project — one that exists is watched
  // as a directory, one that does not is waited for through its parent.
  ...InstructionExtras.ruleDirectories({ config: path.dirname(globalFile), home, project }).flatMap((directory): Watcher.WatchInput[] =>
    existsSync(directory)
      ? [{ path: directory, type: "directory" }]
      : existsSync(path.dirname(directory))
        ? [{ path: directory, type: "file" }]
        : [],
  ),
]
const GLOBAL = "## Instructions: the user's own, for every project"
const PROJECT = "## Instructions: the project's, checked into the codebase"
const LOCAL = "## Instructions: the user's private ones for this project, not checked in"
const GLOBAL_RULE = "## Instructions: a rule of the user's own, for every project"
const PROJECT_RULE = "## Instructions: a rule of the project, checked into the codebase"

describe("InstructionDiscovery", () => {
  it.effect("stores ordered values with last-write-wins precedence", () =>
    Effect.gen(function* () {
      const discovery = yield* InstructionDiscovery.Service
      yield* discovery.transform((editor) => {
        editor.add(file("/repo/AGENTS.md", "first"))
        editor.add(file("/repo/packages/AGENTS.md", "package"))
        editor.add(file("/repo/AGENTS.md", "last"))
        editor.update("/repo/packages/AGENTS.md", (current) => {
          current.content = "updated"
          current.path = AbsolutePath.make("/ignored")
        })
        editor.remove("/missing")
      })

      expect(yield* discovery.list()).toEqual([
        file("/repo/AGENTS.md", "last"),
        file("/repo/packages/AGENTS.md", "updated"),
      ])
    }).pipe(Effect.provide(AppNodeBuilder.build(LayerNode.group([InstructionDiscovery.node, Bus.node])))),
  )

  it.effect("preserves admitted values while the source is unavailable", () =>
    Effect.gen(function* () {
      const discovery = yield* InstructionDiscovery.Service
      yield* discovery.transform((editor) => editor.unavailable())
      expect(
        (yield* readUpdate(
          yield* discovery.load(),
          state({ "core/instructions": [{ path: "/repo/AGENTS.md", content: "old" }] }),
        )).changed,
      ).toBe(false)
    }).pipe(Effect.provide(AppNodeBuilder.build(LayerNode.group([InstructionDiscovery.node, Bus.node])))),
  )

  it.effect("renders granular instruction updates", () =>
    Effect.gen(function* () {
      const discovery = yield* InstructionDiscovery.Service
      yield* discovery.transform((editor) => {
        editor.add(file("/global/AGENTS.md", "global"))
        editor.add(
          file("/repo/AGENTS.md", ["old", ...Array.from({ length: 20 }, (_, index) => `keep ${index}`)].join("\n")),
        )
      })
      const initial = yield* readInitial(yield* discovery.load())

      yield* discovery.transform((editor) => {
        editor.update("/repo/AGENTS.md", (current) => {
          current.content = ["new", ...Array.from({ length: 20 }, (_, index) => `keep ${index}`)].join("\n")
        })
      })
      const modified = (yield* readUpdate(yield* discovery.load(), initial)).text
      expect(modified).toContain("The instructions from /repo/AGENTS.md changed. Here's the diff:")
      expect(modified).toContain("-old\n+new")
      expect(modified).not.toContain("global")

      const rewritten = state({
        "core/instructions": [{ path: "/repo/AGENTS.md", content: "old one\nold two\nold three\nold four" }],
      })
      yield* discovery.transform((editor) => {
        editor.remove("/global/AGENTS.md")
        editor.update("/repo/AGENTS.md", (current) => {
          current.content = "new"
        })
      })
      expect((yield* readUpdate(yield* discovery.load(), rewritten)).text).toBe(
        "The instructions changed:\nInstructions from: /repo/AGENTS.md\nnew",
      )

      yield* discovery.transform((editor) => {
        editor.add(file("/repo/packages/AGENTS.md", "package"))
      })
      const structural = (yield* readUpdate(yield* discovery.load(), initial)).text
      expect(structural).toContain("The instructions from /global/AGENTS.md no longer apply.")
      expect(structural).toContain("New instructions apply from:\nInstructions from: /repo/packages/AGENTS.md\npackage")
      expect(structural).not.toContain("Instructions from: /global/AGENTS.md\nglobal")
    }).pipe(Effect.provide(AppNodeBuilder.build(LayerNode.group([InstructionDiscovery.node, Bus.node])))),
  )

  // Buff (#1137): память аккаунта и память проекта подписаны по-разному — модель видит, что где.
  it.effect("labels the account's memory and the project's memory apart", () =>
    Effect.gen(function* () {
      const discovery = yield* InstructionDiscovery.Service
      yield* discovery.transform((editor) => {
        editor.add(
          new InstructionDiscovery.File({ path: AbsolutePath.make("/home/m/MEMORY.md"), content: "- a\n", kind: "memory", scope: "global" }),
        )
        editor.add(
          new InstructionDiscovery.File({ path: AbsolutePath.make("/data/p/MEMORY.md"), content: "- b\n", kind: "memory", scope: "project" }),
        )
      })
      const initial = yield* readInitial(yield* discovery.load())
      expect(initial.text).toBe(
        block(
          "## Memory that persists across chats: the user's own, for every project (/home/m/MEMORY.md)\n- a",
          "## Memory that persists across chats: this project's (/data/p/MEMORY.md)\n- b",
        ),
      )
    }).pipe(Effect.provide(AppNodeBuilder.build(LayerNode.group([InstructionDiscovery.node, Bus.node])))),
  )

  // Buff (#1137): заметки памяти — данные, а не инструкции: своя подпись и свои слова о перемене.
  it.effect("labels memory notes as memory, and says not to rely on them once they are gone", () =>
    Effect.gen(function* () {
      const discovery = yield* InstructionDiscovery.Service
      const memory = (content: string) =>
        new InstructionDiscovery.File({ path: AbsolutePath.make("/repo/MEMORY.md"), content, kind: "memory" })
      yield* discovery.transform((editor) => {
        editor.add(file("/repo/AGENTS.md", "rules"))
        editor.add(memory("- likes tables\n"))
      })
      const initial = yield* readInitial(yield* discovery.load())
      expect(initial.text).toBe(
        block(
          "## Instructions (/repo/AGENTS.md)\nrules",
          "## Memory that persists across chats (/repo/MEMORY.md)\n- likes tables",
        ),
      )

      yield* discovery.transform((editor) => editor.add(memory("- likes charts\n")))
      const changed = (yield* readUpdate(yield* discovery.load(), initial)).text
      expect(changed).toBe(
        "The memory changed; this replaces what this file showed before:\nMemory from: /repo/MEMORY.md\n- likes charts\n",
      )

      yield* discovery.transform((editor) => editor.remove("/repo/MEMORY.md"))
      expect((yield* readUpdate(yield* discovery.load(), initial)).text).toBe(
        "The memory from /repo/MEMORY.md is no longer part of this chat. Do not rely on anything it said.",
      )
      yield* discovery.transform((editor) => editor.remove("/repo/AGENTS.md"))
      expect((yield* readUpdate(yield* discovery.load(), initial)).text).toBe(
        [
          "Previously loaded instructions no longer apply.",
          "The memory from /repo/MEMORY.md is no longer part of this chat. Do not rely on anything it said.",
        ].join("\n\n"),
      )
      yield* discovery.transform((editor) => editor.add(file("/repo/AGENTS.md", "rules")))
      const fresh = state({ "core/instructions": [{ path: "/repo/AGENTS.md", content: "rules" }] })
      yield* discovery.transform((editor) => editor.add(memory("- likes tables\n")))
      expect((yield* readUpdate(yield* discovery.load(), fresh)).text).toBe(
        "Memory is now loaded from:\nMemory from: /repo/MEMORY.md\n- likes tables\n",
      )
    }).pipe(Effect.provide(AppNodeBuilder.build(LayerNode.group([InstructionDiscovery.node, Bus.node])))),
  )
})

describe("ConfigInstructionPlugin.Plugin", () => {
  it.live("loads global and upward project files and rescans them on change", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const global = path.join(tmp.path, "global")
        const home = path.join(tmp.path, "home")
        const shared = path.join(home, "code")
        const project = path.join(shared, "repo")
        const directory = path.join(project, "packages", "core")
        const outside = path.join(tmp.path, "AGENTS.md")
        const globalFile = path.join(global, "AGENTS.md")
        const sharedFile = path.join(shared, "AGENTS.md")
        const projectFile = path.join(project, "AGENTS.md")
        const packageFile = path.join(directory, "AGENTS.md")
        return Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await fs.mkdir(global, { recursive: true })
            await fs.mkdir(directory, { recursive: true })
            await fs.writeFile(outside, "outside")
            await fs.writeFile(globalFile, "global")
            await fs.writeFile(sharedFile, "shared")
            await fs.writeFile(projectFile, "project")
            await fs.writeFile(packageFile, "package")
          })

          const discovery = yield* start()
          const watcher = yield* Watcher.Test
          // Buff (#1137): every name a directory may hold is watched, top directory first.
          expect(yield* watcher.subscriptions()).toEqual(
            watched(globalFile, home, [home, shared, project, path.join(project, "packages"), directory], project),
          )
          expect(yield* watcher.subscriptions()).not.toContainEqual({
            path: path.join(tmp.path, "AGENTS.md"),
            type: "file",
          })
          const initialized = yield* readInitial(yield* discovery.load())
          expect(initialized.text).toBe(
            // Buff (#1137): from the top directory down to the working one — the nearest is read last.
            block(
              `${GLOBAL} (${globalFile})\nglobal`,
              `${PROJECT} (${sharedFile})\nshared`,
              `${PROJECT} (${projectFile})\nproject`,
              `${PROJECT} (${packageFile})\npackage`,
            ),
          )
          expect(initialized.text).not.toContain("outside")

          yield* Effect.promise(() => fs.writeFile(packageFile, "changed"))
          yield* emitAndWait({ type: "update", path: packageFile })
          const changed = (yield* readUpdate(yield* discovery.load(), initialized)).text
          expect(changed).toContain(`The instructions changed:\nInstructions from: ${packageFile}\nchanged`)
          expect(changed).not.toContain(`Instructions from: ${globalFile}\nglobal`)

          yield* Effect.promise(() => fs.rm(packageFile))
          yield* emitAndWait({ type: "delete", path: packageFile })
          const removed = (yield* readUpdate(yield* discovery.load(), initialized)).text
          expect(removed).toContain(`The instructions from ${packageFile} no longer apply.`)
          expect(removed).not.toContain(`Instructions from: ${globalFile}\nglobal`)

          yield* Effect.promise(() => fs.rm(globalFile))
          yield* emitAndWait({ type: "delete", path: globalFile })
          yield* Effect.promise(() => fs.rm(projectFile))
          yield* emitAndWait({ type: "delete", path: projectFile })
          yield* Effect.promise(() => fs.rm(sharedFile))
          yield* emitAndWait({ type: "delete", path: sharedFile })
          expect((yield* readUpdate(yield* discovery.load(), initialized)).text).toBe(
            "Previously loaded instructions no longer apply.",
          )
        }).pipe(
          Effect.provide(
            instructionLayer({
              config: global,
              home,
              locationServiceLayer: Layer.succeed(
                Location.Service,
                Location.Service.of(
                  location(
                    { directory: AbsolutePath.make(directory) },
                    { projectDirectory: AbsolutePath.make(project) },
                  ),
                ),
              ),
            }),
          ),
        )
      }),
    ),
  )

  it.live("keeps an empty AGENTS.md as available context", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const file = path.join(tmp.path, "AGENTS.md")
          yield* Effect.promise(() => fs.writeFile(file, ""))
          const discovery = yield* start()
          expect((yield* readInitial(yield* discovery.load())).text).toBe(block(`${PROJECT} (${file})\n`))
        }).pipe(
          Effect.provide(
            instructionLayer({
              config: path.join(tmp.path, "global"),
              locationServiceLayer: Layer.succeed(
                Location.Service,
                Location.Service.of(location({ directory: AbsolutePath.make(tmp.path) })),
              ),
            }),
          ),
        ),
      ),
    ),
  )

  it.live("discovers a newly created instruction file above the project root", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const home = path.join(tmp.path, "home")
        const shared = path.join(home, "code")
        const project = path.join(shared, "repo")
        const intermediate = path.join(shared, "AGENTS.md")
        const directory = path.join(project, "core")
        const projectFile = path.join(project, "AGENTS.md")
        return Effect.gen(function* () {
          yield* Effect.promise(() => fs.mkdir(directory, { recursive: true }))
          yield* Effect.promise(() => fs.writeFile(projectFile, "project"))
          const discovery = yield* start()
          expect((yield* readInitial(yield* discovery.load())).text).toBe(block(`${PROJECT} (${projectFile})\nproject`))

          yield* Effect.promise(() => fs.writeFile(intermediate, "intermediate"))
          yield* emitAndWait({ type: "create", path: intermediate })

          expect((yield* readInitial(yield* discovery.load())).text).toBe(
            block(`${PROJECT} (${intermediate})\nintermediate`, `${PROJECT} (${projectFile})\nproject`),
          )
        }).pipe(
          Effect.provide(
            instructionLayer({
              config: path.join(tmp.path, "global"),
              home,
              locationServiceLayer: Layer.succeed(
                Location.Service,
                Location.Service.of(
                  location(
                    { directory: AbsolutePath.make(directory) },
                    { projectDirectory: AbsolutePath.make(project) },
                  ),
                ),
              ),
            }),
          ),
        )
      }),
    ),
  )

  it.live("stops instruction candidates at the project root outside home", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const global = path.join(tmp.path, "global")
        const home = path.join(tmp.path, "home")
        const project = path.join(tmp.path, "scratch", "repo")
        const directory = path.join(project, "packages", "core")
        return Effect.gen(function* () {
          yield* Effect.promise(() => fs.mkdir(directory, { recursive: true }))
          yield* start()
          const watcher = yield* Watcher.Test
          expect(yield* watcher.subscriptions()).toEqual(
            watched(path.join(global, "AGENTS.md"), home, [project, path.join(project, "packages"), directory]),
          )
        }).pipe(
          Effect.provide(
            instructionLayer({
              config: global,
              home,
              locationServiceLayer: Layer.succeed(
                Location.Service,
                Location.Service.of(
                  location(
                    { directory: AbsolutePath.make(directory) },
                    { projectDirectory: AbsolutePath.make(project) },
                  ),
                ),
              ),
            }),
          ),
        )
      }),
    ),
  )

  // Buff (#1137, проверки T21–T23, T29–T31, T34–T35 задания): имена, порядок и подготовка содержимого.
  const inProject = <A, E>(
    files: Record<string, string>,
    body: (at: { project: string; directory: string; global: string; tmp: string }) => Effect.Effect<A, E, any>,
    links: Record<string, string> = {},
  ) =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const [global, home] = [path.join(tmp.path, "global"), path.join(tmp.path, "home")]
        const project = path.join(tmp.path, "scratch", "repo")
        const directory = path.join(project, "api")
        const place = (name: string) => path.join(tmp.path, name)
        return Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await fs.mkdir(directory, { recursive: true })
            for (const [name, content] of Object.entries(files)) {
              await fs.mkdir(path.dirname(place(name)), { recursive: true })
              await fs.writeFile(place(name), content)
            }
            for (const [name, target] of Object.entries(links)) {
              await fs.mkdir(path.dirname(place(name)), { recursive: true })
              await fs.symlink(place(target), place(name))
            }
          })
          return yield* body({ project, directory, global, tmp: tmp.path })
        }).pipe(
          Effect.provide(
            instructionLayer({
              config: global,
              home,
              locationServiceLayer: Layer.succeed(
                Location.Service,
                Location.Service.of(
                  location(
                    { directory: AbsolutePath.make(directory) },
                    { projectDirectory: AbsolutePath.make(project) },
                  ),
                ),
              ),
            }),
          ),
        )
      }),
    )
  const LOCAL = "## Instructions: the user's private ones for this project, not checked in"

  it.live("reads the user's file, then each directory top-down: its project files, then the private one", () =>
    inProject(
      {
        "global/AGENTS.md": "global",
        "scratch/repo/AGENTS.md": "root",
        "scratch/repo/.buff/AGENTS.md": "root buff",
        "scratch/repo/AGENTS.local.md": "root mine",
        "scratch/repo/api/AGENTS.md": "api",
        "scratch/repo/api/AGENTS.local.md": "api mine",
        // A file of ours exists, so the other client's names stay unread.
        "scratch/repo/CLAUDE.md": "other client",
      },
      ({ project, directory, global }) =>
        Effect.gen(function* () {
          const discovery = yield* start()
          expect((yield* readInitial(yield* discovery.load())).text).toBe(
            block(
              `${GLOBAL} (${path.join(global, "AGENTS.md")})\nglobal`,
              `${PROJECT} (${path.join(project, "AGENTS.md")})\nroot`,
              `${PROJECT} (${path.join(project, ".buff", "AGENTS.md")})\nroot buff`,
              `${LOCAL} (${path.join(project, "AGENTS.local.md")})\nroot mine`,
              `${PROJECT} (${path.join(directory, "AGENTS.md")})\napi`,
              `${LOCAL} (${path.join(directory, "AGENTS.local.md")})\napi mine`,
            ),
          )
          expect(discovery.policy?.()?.ours).toBe(true)
        }),
    ),
  )

  it.live("without a file of ours reads the other client's: CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md", () =>
    inProject(
      {
        "scratch/repo/CLAUDE.md": "root",
        "scratch/repo/.claude/CLAUDE.md": "root dir",
        "scratch/repo/api/CLAUDE.local.md": "mine",
      },
      ({ project, directory }) =>
        Effect.gen(function* () {
          const discovery = yield* start()
          expect((yield* readInitial(yield* discovery.load())).text).toBe(
            block(
              `${PROJECT} (${path.join(project, "CLAUDE.md")})\nroot`,
              `${PROJECT} (${path.join(project, ".claude", "CLAUDE.md")})\nroot dir`,
              `${LOCAL} (${path.join(directory, "CLAUDE.local.md")})\nmine`,
            ),
          )
          expect(discovery.policy?.()?.ours).toBe(false)
        }),
    ),
  )

  it.live("loads the same content once, drops block comments, and leaves a link out of the project unread", () =>
    inProject(
      {
        "scratch/repo/AGENTS.md": "<!-- for maintainers -->\nrules\n",
        "scratch/repo/api/AGENTS.local.md": "rules\n",
        "elsewhere/shared.md": "outside",
      },
      ({ project, tmp }) =>
        Effect.gen(function* () {
          const discovery = yield* start()
          expect((yield* readInitial(yield* discovery.load())).text).toBe(
            block(`${PROJECT} (${path.join(project, "AGENTS.md")})\nrules`),
          )
          // A link out of the project — a file's or a rule's — is not followed, and the user is told.
          const target = yield* Effect.promise(() => fs.realpath(path.join(tmp, "elsewhere", "shared.md")))
          expect(discovery.warnings?.()).toEqual([
            { kind: "outside-link", path: path.join(project, "api", "AGENTS.md"), target },
            { kind: "outside-link", path: path.join(project, ".buff", "rules", "team.md"), target },
          ])
        }),
      {
        "scratch/repo/.buff/AGENTS.md": "scratch/repo/AGENTS.md",
        "scratch/repo/api/AGENTS.md": "elsewhere/shared.md",
        "scratch/repo/.buff/rules/team.md": "elsewhere/shared.md",
      },
    ),
  )

  it.live("warns when the instructions of a start are large; a file over the size limit would be skipped", () =>
    inProject({ "scratch/repo/AGENTS.md": "x".repeat(30_000), "scratch/repo/api/AGENTS.md": "y".repeat(10_001) }, () =>
      Effect.gen(function* () {
        const discovery = yield* start()
        expect(discovery.warnings?.()).toEqual([{ kind: "startup-size", chars: 40_001, limit: 40_000 }])
        expect(yield* discovery.list()).toHaveLength(2)
      }),
    ),
  )

  // #1137, T18 / T57f / T57g: whose files are read is a setting (here set by the operator's variable).
  const ALL = ["user file", "user rule", "project file", "project rule", "local file"]
  for (const [sources, read, waiting] of [
    ["user,project,local", ALL, 1],
    // Without `project`: neither the project's files nor its rules, with or without paths.
    ["user,local", ["user file", "user rule", "local file"], 0],
    // Without `local`: the private file is not read.
    ["user,project", ["user file", "user rule", "project file", "project rule"], 1],
    ["project", ["project file", "project rule"], 1],
    // None: no instruction file reaches the chat.
    ["none", [], 0],
  ] as const)
    it.live(`instruction sources "${sources}": only the sources that are switched on are read`, () =>
      inProject(
        {
          "global/AGENTS.md": "user file",
          "global/rules/mine.md": "user rule",
          "scratch/repo/AGENTS.md": "project file",
          "scratch/repo/AGENTS.local.md": "local file",
          "scratch/repo/.buff/rules/team.md": "project rule",
          "scratch/repo/.buff/rules/web.md": "---\npaths: web/**\n---\nweb rule",
        },
        () =>
          Effect.gen(function* () {
            process.env[InstructionFiles.SOURCES_ENV] = sources
            const discovery = yield* start()
            const files = yield* discovery.list()
            const text = Array.isArray(files) ? files.map((item) => item.content).join("\n") : ""
            expect(ALL.filter((part) => text.includes(part))).toEqual([...read])
            expect((discovery.policy?.()?.rules ?? []).length).toBe(waiting)
          }).pipe(Effect.ensuring(Effect.sync(() => delete process.env[InstructionFiles.SOURCES_ENV]))),
      ),
    )

  it.live("a rule directory that does not exist yet is waited for, and watched once it appears", () =>
    inProject({ "scratch/repo/AGENTS.md": "root", "scratch/repo/.buff/keep": "" }, ({ project }) =>
      Effect.gen(function* () {
        const discovery = yield* start()
        const watcher = yield* Watcher.Test
        const rules = path.join(project, ".buff", "rules")
        // Not there yet: no directory watch that would fail, only a wait through the parent.
        expect(yield* watcher.subscriptions()).toContainEqual({ path: rules, type: "file" })
        expect(yield* watcher.subscriptions()).not.toContainEqual({ path: rules, type: "directory" })
        yield* Effect.promise(async () => {
          await fs.mkdir(rules)
          await fs.writeFile(path.join(rules, "testing.md"), "testing rule")
        })
        yield* emitAndWait({ path: rules, type: "create" })
        expect(yield* watcher.subscriptions()).toContainEqual({ path: rules, type: "directory" })
        expect((yield* readInitial(yield* discovery.load())).text).toContain("testing rule")
      }),
    ),
  )

  it.live("rules without paths load at the start; imports follow their file; an outside import waits for a yes", () =>
    inProject(
      {
        "global/AGENTS.md": "global",
        "global/rules/mine.md": "user rule",
        "scratch/repo/AGENTS.md": "root\n@docs/style.md\n@../../outside/team.md\n",
        "scratch/repo/AGENTS.local.md": "mine here",
        "scratch/repo/docs/style.md": "style",
        "scratch/repo/.buff/rules/testing.md": "---\nowner: qa\n---\ntesting rule",
        "scratch/repo/.buff/rules/web.md": "---\npaths: web/**\n---\nweb rule",
        "outside/team.md": "team",
      },
      ({ project, global, tmp }) =>
        Effect.gen(function* () {
          const discovery = yield* start()
          const before = block(
            `${GLOBAL} (${path.join(global, "AGENTS.md")})\nglobal`,
            // A rule is named as a rule, and stands with its owner's files: the project's rules come
            // right after the project's own files of the top directory, before any private file.
            `${GLOBAL_RULE} (${path.join(global, "rules", "mine.md")})\nuser rule`,
            `${PROJECT} (${path.join(project, "AGENTS.md")})\nroot\n@docs/style.md\n@../../outside/team.md`,
            `${PROJECT} (${path.join(project, "docs", "style.md")})\nstyle`,
            `${PROJECT_RULE} (${path.join(project, ".buff", "rules", "testing.md")})\ntesting rule`,
            `${LOCAL} (${path.join(project, "AGENTS.local.md")})\nmine here`,
          )
          expect((yield* readInitial(yield* discovery.load())).text).toBe(before)
          // Who brought each file in is kept with it, for the list the user sees.
          expect(discovery.policy?.()?.brought).toEqual([
            { path: path.join(global, "rules", "mine.md"), kind: "rule", scope: "global" },
            {
              path: path.join(project, "docs", "style.md"),
              kind: "import",
              scope: "project",
              from: path.join(project, "AGENTS.md"),
            },
            { path: path.join(project, ".buff", "rules", "testing.md"), kind: "rule", scope: "project" },
            { path: path.join(project, ".buff", "rules", "web.md"), kind: "rule", scope: "project", paths: ["web/**"] },
          ])
          const policy = discovery.policy?.()
          expect(policy?.rules).toEqual([
            { path: path.join(project, ".buff", "rules", "web.md"), paths: ["web/**"], scope: "project" },
          ])
          expect(policy?.imports?.state).toBe("pending")
          expect(policy?.imports?.paths).toEqual([path.join(tmp, "outside", "team.md")])

          yield* policy!.imports!.decide("declined")
          expect(discovery.policy?.()?.imports?.state).toBe("declined")
          expect((yield* readInitial(yield* discovery.load())).text).toBe(before)

          yield* discovery.policy!()!.imports!.decide("approved")
          expect(discovery.policy?.()?.imports?.state).toBe("approved")
          expect((yield* readInitial(yield* discovery.load())).text).toContain(
            `${PROJECT} (${path.join(tmp, "outside", "team.md")})\nteam`,
          )
        }),
    ),
  )

  it.effect("isolates source failure without failing activation", () => {
    const failingFS = Layer.effect(
      FSUtil.Service,
      FSUtil.Service.pipe(
        Effect.map((fs) =>
          FSUtil.Service.of({ ...fs, up: () => Effect.fail(new FSUtil.FileSystemError({ method: "up" })) }),
        ),
      ),
    ).pipe(Layer.provide(LayerNode.compile(FSUtil.node)))
    return Effect.gen(function* () {
      const discovery = yield* start()
      expect(
        (yield* readUpdate(
          yield* discovery.load(),
          state({ "core/instructions": [{ path: "/repo/AGENTS.md", content: "old" }] }),
        )).changed,
      ).toBe(false)
    }).pipe(
      Effect.provide(
        instructionLayer({
          filesystemLayer: failingFS,
          locationServiceLayer: Layer.succeed(
            Location.Service,
            Location.Service.of(location({ directory: AbsolutePath.make("/repo") })),
          ),
        }),
      ),
    )
  })

  it.effect("marks a discovered file that disappears before read as unavailable", () => {
    const discovered = AbsolutePath.make("/repo/AGENTS.md")
    const racingFS = Layer.effect(
      FSUtil.Service,
      FSUtil.Service.pipe(
        Effect.map((fs) =>
          FSUtil.Service.of({
            ...fs,
            up: () => Effect.succeed([discovered]),
            readFileStringSafe: () => Effect.undefined,
          }),
        ),
      ),
    ).pipe(Layer.provide(LayerNode.compile(FSUtil.node)))
    return Effect.gen(function* () {
      const discovery = yield* start()
      expect(
        (yield* readUpdate(
          yield* discovery.load(),
          state({ "core/instructions": [{ path: discovered, content: "old" }] }),
        )).changed,
      ).toBe(false)
    }).pipe(
      Effect.provide(
        instructionLayer({
          filesystemLayer: racingFS,
          locationServiceLayer: Layer.succeed(
            Location.Service,
            Location.Service.of(location({ directory: AbsolutePath.make("/repo") })),
          ),
        }),
      ),
    )
  })

  it.effect("canonicalizes boundaries and honors project opt-out", () =>
    Effect.gen(function* () {
      const observed: { values: { targets: string[]; start: string; stop?: string }[] } = { values: [] }
      const observingFS = Layer.effect(
        FSUtil.Service,
        FSUtil.Service.pipe(
          Effect.map((fs) =>
            FSUtil.Service.of({
              ...fs,
              up: (options) => Effect.sync(() => (observed.values.push(options), [])),
            }),
          ),
        ),
      ).pipe(Layer.provide(LayerNode.compile(FSUtil.node)))

      yield* start().pipe(
        Effect.provide(
          instructionLayer({
            filesystemLayer: observingFS,
            locationServiceLayer: Layer.succeed(
              Location.Service,
              Location.Service.of(
                location({ directory: AbsolutePath.make("/repo/") }, { projectDirectory: AbsolutePath.make("/repo") }),
              ),
            ),
          }),
        ),
      )
      yield* start().pipe(
        Effect.provide(
          instructionLayer({
            filesystemLayer: observingFS,
            project: false,
            locationServiceLayer: Layer.succeed(
              Location.Service,
              Location.Service.of(location({ directory: AbsolutePath.make("/repo") })),
            ),
          }),
        ),
      )
      yield* start().pipe(
        Effect.provide(
          instructionLayer({
            filesystemLayer: observingFS,
            locationServiceLayer: Layer.succeed(
              Location.Service,
              Location.Service.of(
                location(
                  { directory: AbsolutePath.make("/outside") },
                  { projectDirectory: AbsolutePath.make("/repo") },
                ),
              ),
            ),
          }),
        ),
      )

      const repo = path.resolve("/repo")
      expect(observed.values).toEqual([{ targets: InstructionFiles.NAMES, start: repo, stop: repo }])
    }),
  )
})

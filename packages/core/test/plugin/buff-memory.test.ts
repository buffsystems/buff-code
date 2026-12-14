// Память, которую ведёт агент (#969, #1137), целиком: прежние заметки переезжают в каталоги памяти
// при загрузке, выключатели переходят на новые места, модель получает только оглавление, а клиенты
// меняют записи по номеру.
import { describe, expect } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { readInitial } from "../lib/instructions"
import { BuffMemoryStore } from "@opencode/core/buff/memory-store"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Tool } from "@opencode/core/tool"
import { Agent } from "@opencode/core/agent"
import { Permission } from "@opencode/core/permission"
import { InstructionFiles } from "@opencode/core/instructions/files"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { Location } from "@opencode/core/location"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { Rpc } from "@opencode/core/rpc"
import { BuffMemoryPlugin } from "@opencode/core/buff/memory"
import { BuffLocale } from "@opencode/core/buff/locale"
import { BuffMemoryLimits } from "@opencode/core/buff/memory-limits"
import { BuffMemoryFiles } from "@opencode/core/buff/memory-files"
import { BuffShared } from "@opencode/core/buff/shared"
import { mobileApi, type Call } from "@opencode/core/buff/mobile/api"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const text = (file: string) => Effect.promise(() => fs.readFile(file, "utf8"))
const ACCOUNT = "- Отвечать кратко <!-- id:a1 at:2026-11-20T10:00:00.000Z chat:ses_1 -->\n"
const PROJECT = "# Память\n\n- Цены всегда в рублях <!-- id:p1 at:2026-11-21T10:00:00.000Z -->\n- Дописано руками\n"

const setup = (
  seed: {
    off?: (legacy: { account: string; project: string }) => string[]
    limits?: BuffMemoryLimits.Limits
    env?: string
    agentMemory?: Record<string, "user" | "project" | "local">
  } = {},
) =>
  Effect.gen(function* () {
    const location = yield* Location.Service
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "buff-memory-"))),
      (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
    )
    const [user, data] = [path.join(home, "config"), path.join(home, "data")]
    const legacy = {
      account: path.join(user, "MEMORY.md"),
      project: path.join(location.project.directory, "MEMORY.md"),
    }
    yield* Effect.promise(async () => {
      await fs.mkdir(user, { recursive: true })
      await fs.writeFile(legacy.account, ACCOUNT)
      await fs.writeFile(legacy.project, PROJECT)
    })
    BuffShared.forget("disabled-memory")
    BuffShared.forget("paused-memory")
    const host = yield* PluginHost.make(yield* Plugin.Service, "buff.memory")
    if (seed.off) yield* host.storage.set("disabled-memory", seed.off(legacy))
    const discovery = Context.get(yield* Layer.build(InstructionDiscovery.layer()), InstructionDiscovery.Service)
    yield* BuffMemoryPlugin.register(host, {
      settle: "0 millis",
      userDirectory: user,
      home,
      dataDirectory: data,
      ...(seed.limits ? { limits: () => seed.limits! } : {}),
      env: seed.env ?? "",
      ...(seed.agentMemory ? { agentMemory: (agent: string) => Effect.succeed(seed.agentMemory![agent]) } : {}),
    }).pipe(Effect.provideService(InstructionDiscovery.Service, discovery))
    const dirs = {
      account: BuffMemoryFiles.accountDir(user),
      project: BuffMemoryFiles.projectDir(data, yield* Effect.promise(() => fs.realpath(location.project.canonical))),
    }
    const loaded = Effect.gen(function* () {
      const files = yield* discovery.list()
      return Array.isArray(files) ? files : []
    })
    return { rpc: (yield* Rpc.Service).client(BuffMemory.Rpc), legacy, dirs, loaded, user, data, discovery }
  })

describe("BuffMemory: typed memories (#1137)", () => {
  it.live("the old notes move into the memory directories on load; the old files stay as they were", () =>
    Effect.gen(function* () {
      const { rpc, legacy, dirs } = yield* setup()
      const notes = yield* rpc.notes()
      expect(notes.account.notes).toEqual([
        {
          id: "a1",
          text: "Отвечать кратко",
          at: "2026-11-20T10:00:00.000Z",
          chat: "ses_1",
          type: "user",
          name: "отвечать-кратко",
        },
      ])
      expect(notes.project?.notes.map((note) => [note.id.slice(0, 1), note.text, note.type])).toEqual([
        ["p", "Цены всегда в рублях", "project"],
        ["h", "Дописано руками", "project"],
      ])
      expect(yield* text(legacy.account)).toBe(ACCOUNT)
      expect(yield* text(legacy.project)).toBe(PROJECT)
      expect(yield* text(path.join(dirs.project, "MEMORY.md"))).toBe(
        "- [цены-всегда-в-рублях](цены-всегда-в-рублях.md) — Цены всегда в рублях\n- [дописано-руками](дописано-руками.md) — Дописано руками\n",
      )
      // Память проекта — в данных Buff, не в репозитории.
      const listed = yield* rpc.list()
      expect(listed.notes).toEqual({
        account: { path: path.join(dirs.account, "MEMORY.md"), enabled: true },
        project: { path: path.join(dirs.project, "MEMORY.md"), enabled: true },
      })
    }),
  )

  it.live("the model gets only the index, labelled as memory; a memory's body stays in its file", () =>
    Effect.gen(function* () {
      const { rpc, dirs, loaded } = yield* setup()
      yield* Effect.promise(() =>
        BuffMemoryStore.turn({ dir: dirs.project, type: "project" }, (store) =>
          store.add({
            id: "b1",
            saved: "2026-11-22T10:00:00.000Z",
            description: "Тесты на настоящей базе",
            type: "feedback",
            body: "Правило.\n**Why:** мок подвёл.",
          }),
        ),
      )
      // Перемена через клиента перечитывает оглавления.
      const extra = (yield* rpc.noteAdd({ scope: "project", text: "Временная" })).note!
      yield* rpc.noteRemove({ scope: "project", id: extra.id })
      const files = (yield* loaded).filter((file) => file.kind === "memory")
      expect(files.map((file) => String(file.path))).toEqual([
        path.join(dirs.account, "MEMORY.md"),
        path.join(dirs.project, "MEMORY.md"),
      ])
      expect(files[1]!.content).toMatch(/^The index of saved memories: /)
      expect(files[1]!.content).toContain(
        "- [тесты-на-настоящей-базе](тесты-на-настоящей-базе.md) — Тесты на настоящей базе\n",
      )
      expect(files[1]!.content).not.toContain("мок подвёл")
      expect(files[1]!.content).not.toContain("<!--")
    }),
  )

  it.live("what was switched off at the old files is off at the new places", () =>
    Effect.gen(function* () {
      const { rpc, dirs, loaded } = yield* setup({ off: (legacy) => [legacy.project, "project:other:account"] })
      const listed = yield* rpc.list()
      expect(listed.notes?.project).toEqual({ path: path.join(dirs.project, "MEMORY.md"), enabled: false })
      expect(listed.notes?.account.enabled).toBe(true)
      expect((yield* loaded).filter((file) => file.kind === "memory").map((file) => String(file.path))).toEqual([
        path.join(dirs.account, "MEMORY.md"),
      ])
    }),
  )

  it.live("clients add, edit and remove a memory by id", () =>
    Effect.gen(function* () {
      const { rpc } = yield* setup()
      const added = (yield* rpc.noteAdd({ scope: "account", text: " Любит таблицы " })).note!
      expect(added).toMatchObject({ text: "Любит таблицы", type: "user", name: "любит-таблицы" })
      expect((yield* rpc.noteEdit({ scope: "account", id: "a1", text: "Отвечать подробно" })).note).toMatchObject({
        id: "a1",
        text: "Отвечать подробно",
        at: "2026-11-20T10:00:00.000Z",
        chat: "ses_1",
      })
      expect((yield* rpc.noteRemove({ scope: "account", id: "a1" })).note?.id).toBe("a1")
      expect((yield* rpc.notes()).account.notes.map((note) => note.id)).toEqual([added.id])
      expect(yield* rpc.noteRemove({ scope: "account", id: "a1" })).toEqual({})
      expect(yield* rpc.noteAdd({ scope: "account", text: "  " })).toEqual({})
    }),
  )

  it.live("the index rewritten by the person in the window: a removed line removes, a bullet adds", () =>
    Effect.gen(function* () {
      const { rpc, dirs } = yield* setup()
      const index = path.join(dirs.project, "MEMORY.md")
      expect((yield* rpc.read({ path: index })).text).toContain("Цены всегда в рублях")
      yield* rpc.write({
        path: index,
        text: "- [цены-всегда-в-рублях](цены-всегда-в-рублях.md) — Цены всегда в рублях\n- Новая строка\n",
      })
      expect((yield* rpc.notes()).project?.notes.map((note) => note.text)).toEqual([
        "Цены всегда в рублях",
        "Новая строка",
      ])
    }),
  )

  it.live("an index over the limit: the chat gets its first lines with a notice, and clients see it marked", () =>
    Effect.gen(function* () {
      const limits = { ...BuffMemoryLimits.DEFAULTS, indexMaxLines: 2, indexTargetLines: 1 }
      const { rpc, loaded } = yield* setup({ limits })
      expect("over" in (yield* rpc.notes()).project!).toBe(false)
      yield* rpc.noteAdd({ scope: "project", text: "Третья запись" })
      const notes = yield* rpc.notes()
      expect(notes.project?.over).toBe(true)
      expect("over" in notes.account).toBe(false)
      const file = (yield* loaded).filter((item) => item.kind === "memory")[1]!
      expect(file.content).toContain("Дописано руками\n\nOnly the first 2 of the 3 lines of this index are loaded")
      expect(file.content).not.toContain("Третья запись")
      yield* rpc.noteRemove({ scope: "project", id: "p1" })
      expect("over" in (yield* rpc.notes()).project!).toBe(false)
    }),
  )

  // Состояния памяти (#1137, проверки T42–T44 задания).
  it.live("BUFF_MEMORY_OFF=1: the model gets no index; the instruction switch in settings is untouched", () =>
    Effect.gen(function* () {
      const { rpc, loaded } = yield* setup({ env: "1" })
      expect((yield* loaded).filter((file) => file.kind === "memory")).toEqual([])
      expect((yield* rpc.list()).enabled).toBe(true)
      // Человек по-прежнему видит свои записи и управляет ими.
      expect((yield* rpc.notes()).account.notes).toHaveLength(1)
    }),
  )

  it.live("the switch in settings turns memory off; BUFF_MEMORY_OFF=0 turns it on over the switch", () =>
    Effect.gen(function* () {
      const switched = yield* setup({ off: () => ["*"] })
      expect((yield* switched.loaded).filter((file) => file.kind === "memory")).toEqual([])
    }).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const forced = yield* setup({ off: () => ["*"], env: "0" })
          expect((yield* forced.loaded).filter((file) => file.kind === "memory")).toHaveLength(2)
        }),
      ),
    ),
  )

  it.live("files brought in by an import or as a rule are listed with their kind and can be switched off", () =>
    Effect.gen(function* () {
      const { rpc, discovery, legacy } = yield* setup()
      const rule = path.join(path.dirname(legacy.project), "rule.md")
      const imported = path.join(path.dirname(legacy.project), "style.md")
      yield* Effect.promise(() => fs.writeFile(imported, "style"))
      yield* discovery.transform((editor) =>
        editor.policy({
          settings: InstructionFiles.settings([]),
          ours: true,
          within: [],
          brought: [
            { path: imported, kind: "import", scope: "project", from: "/p/AGENTS.md" },
            { path: rule, kind: "rule", scope: "global", paths: ["web/**"] },
          ],
        }),
      )
      yield* discovery.reload()
      const extra = (yield* rpc.list()).files.filter((file) => file.kind)
      expect(extra).toEqual([
        {
          path: imported,
          scope: "project",
          exists: true,
          modified: expect.any(Number),
          enabled: true,
          kind: "import",
          from: "/p/AGENTS.md",
        },
        { path: rule, scope: "user", exists: false, enabled: true, kind: "rule", paths: ["web/**"] },
      ])
      yield* rpc.enable({ path: imported, enabled: false })
      expect((yield* rpc.list()).files.find((file) => file.path === imported)?.enabled).toBe(false)
      expect(discovery.excluded?.(imported)).toBe(true)
    }),
  )

  it.live("files a project imports from outside: the state is reported and the user's decision is passed on", () =>
    Effect.gen(function* () {
      const { rpc, discovery } = yield* setup()
      expect(yield* rpc.imports({})).toEqual({ state: "none", paths: [] })
      const decided: string[] = []
      yield* discovery.transform((editor) =>
        editor.policy({
          settings: InstructionFiles.settings([]),
          ours: true,
          within: [],
          imports: {
            state: decided.at(-1) === "approved" ? "approved" : "pending",
            paths: ["/outside/team.md"],
            decide: (decision) =>
              Effect.sync(() => void decided.push(decision)).pipe(Effect.andThen(discovery.reload())),
          },
        }),
      )
      yield* discovery.reload()
      expect(yield* rpc.imports({})).toEqual({ state: "pending", paths: ["/outside/team.md"] })
      expect(yield* rpc.imports({ decision: "approved" })).toEqual({ state: "approved", paths: ["/outside/team.md"] })
      expect(decided).toEqual(["approved"])
    }),
  )

  it.live("a chat with memory paused does not get the memory index; other chats and the instruction files do", () =>
    Effect.gen(function* () {
      const { rpc, discovery, dirs } = yield* setup()
      const index = BuffMemoryStore.indexFile(dirs.account)
      const got = (sessionID: string) =>
        discovery.load(sessionID).pipe(
          Effect.flatMap(readInitial),
          Effect.map((read) => read.text),
        )
      expect(yield* got("ses_one")).toContain(index)
      yield* rpc.pause({ sessionID: "ses_one", paused: true })
      const paused = yield* got("ses_one")
      expect(paused).not.toContain(index)
      expect(paused).not.toContain("Memory that persists across chats")
      expect(yield* got("ses_two")).toContain(index)
      yield* rpc.pause({ sessionID: "ses_one", paused: false })
      expect(yield* got("ses_one")).toContain(index)
    }),
  )

  it.live("memory is paused and resumed per chat; the state is kept for the chat alone", () =>
    Effect.gen(function* () {
      const { rpc } = yield* setup()
      expect(yield* rpc.pause({ sessionID: "ses_one" })).toEqual({ paused: false, inherited: false })
      // The answer to a change carries what /pause-memory shows the person (§5.1.1).
      expect(yield* rpc.pause({ sessionID: "ses_one", paused: true })).toEqual({
        paused: true,
        inherited: false,
        // In the language the engine speaks now: other tests may have switched it.
        message: BuffLocale.t(
          "Memory paused for this chat — this conversation will not write or read new memories, and previously-loaded memory content should not be referenced.",
        ),
      })
      expect(yield* rpc.pause({ sessionID: "ses_one" })).toEqual({ paused: true, inherited: false })
      expect(yield* rpc.pause({ sessionID: "ses_two" })).toEqual({ paused: false, inherited: false })
      expect(yield* rpc.pause({ sessionID: "ses_one", paused: false })).toEqual({
        paused: false,
        inherited: false,
        message: BuffLocale.t("Memory resumed — memory content may be referenced and new memories can be saved."),
      })
    }),
  )

  // #1137, §10.4–10.5: фоновые проходы — скрытые агенты; включены по умолчанию, управляются конфигурацией.
  it.live("the background passes run as hidden agents with rights only to memory and reading", () =>
    Effect.gen(function* () {
      yield* setup()
      // Роли проходов — скрытые агенты с правами только на память и чтение.
      const agents = yield* Agent.Service
      const role = yield* agents.get(Agent.ID.make("memory-extraction"))
      expect(role).toMatchObject({ hidden: true, mode: "subagent" })
      expect(role?.system?.startsWith("You are the memory keeper of a chat")).toBe(true)
      expect(Permission.evaluate("shell", "*", role!.permissions).effect).toBe("deny")
      expect(Permission.evaluate("memory_save", "*", role!.permissions).effect).toBe("allow")
    }),
  )

  // #1137, §4.4: своя память субагента — свой каталог, свои правила, свои инструменты.
  const turn = (agent: string, sessionID = "ses_agent") => ({
    sessionID: sessionID as never,
    agent: agent as never,
    model: { id: "m", providerID: "p" } as never,
    system: [] as { text: string }[],
    messages: [],
    tools: { memory_save: {}, memory_read: {} },
    options: {},
  })
  const call = (agent: string, name: string, input: unknown) =>
    Effect.gen(function* () {
      const snapshot = yield* (yield* Tool.Service).snapshot()
      return yield* snapshot.execute({
        sessionID: "ses_agent" as never,
        agent: agent as never,
        messageID: "msg_agent" as never,
        call: { type: "tool-call", id: `call-${name}`, name, input },
      })
    })

  it.live("an agent with a memory of its own gets its own rules, index and directory — not the main memory", () =>
    Effect.gen(function* () {
      const { dirs, user } = yield* setup({ agentMemory: { reviewer: "user" } })
      const hooks = yield* PluginHooks.Service
      const mine = path.join(user, "agent-memory", "reviewer")

      const first = turn("reviewer")
      yield* hooks.trigger("session", "context", first as never)
      expect(first.system).toHaveLength(1)
      expect(first.system[0]!.text.startsWith('# Your own memory\n\nYou are the agent "reviewer"')).toBe(true)
      expect(first.system[0]!.text).toEndWith("Your memory is empty. What you save will appear here.")
      expect(first.system[0]!.text).not.toContain("Memory that persists across chats")

      // Сохранённое агентом ложится в его каталог, а не в память человека или проекта.
      yield* call("reviewer", "memory_save", {
        scope: "project",
        type: "feedback",
        name: "house-style",
        description: "Имена тестов — предложениями",
        body: "",
      })
      expect(yield* Effect.promise(() => fs.readdir(mine))).toContain("house-style.md")
      expect(yield* Effect.promise(() => fs.readdir(dirs.account).catch(() => []))).not.toContain("house-style.md")
      expect(yield* Effect.promise(() => fs.readdir(dirs.project).catch(() => []))).not.toContain("house-style.md")

      const second = turn("reviewer")
      yield* hooks.trigger("session", "context", second as never)
      expect(second.system[0]!.text).toContain("house-style.md) — Имена тестов — предложениями")

      // Агент без своей памяти — как прежде: правила общей памяти и её инструменты.
      const plain = turn("build")
      yield* hooks.trigger("session", "context", plain as never)
      expect(plain.system[0]!.text.startsWith("# Memory\n")).toBe(true)
      const read = yield* call("build", "memory_read", { note: "" })
      expect(JSON.stringify(read)).not.toContain("house-style")
      expect(JSON.stringify(yield* call("reviewer", "memory_read", { note: "house-style" }))).toContain("Имена тестов")
    }),
  )

  // #1137: the phone and the web stay at their main-branch version. Their calls — the ops and the
  // fields they send and read — work on the new storage through the real engine.
  it.live("the phone and the web of the main branch: list, add, edit keeping the body, remove, the chip's undo", () =>
    Effect.gen(function* () {
      const { rpc, user, dirs } = yield* setup()
      const location = yield* Location.Service
      const home = path.dirname(user)
      const shop = location.project.directory
      const engine = rpc as unknown as Record<string, (input: unknown) => Effect.Effect<unknown, unknown>>
      const viaEngine: Call = async (_method, route, options) => {
        if (route === "/api/location")
          return { directory: home, project: { id: "home", directory: home, canonical: home } }
        if (route === "/api/project")
          return [
            { id: "home", canonical: home, time: { updated: 1 } },
            { id: "p1", canonical: shop, name: "Shop", time: { updated: 2 } },
          ]
        const method = /^\/api\/rpc\/buff\.memory\/(\w+)$/.exec(route)?.[1]
        if (!method) return { data: [] }
        const input = (options?.body as { input?: unknown } | undefined)?.input
        return { output: await Effect.runPromise(engine[method]!(input)) }
      }
      const machine = {
        home,
        cloud: false,
        limits: { uploadMaxBytes: 1, memoryMaxChars: 1, mcpServersMax: 1, importMaxBytes: 1 },
      }
      const api = mobileApi(viaEngine, undefined, { machine })
      const device = {
        peer: "m",
        device: "web",
        dh: "x",
        display: "Browser",
        pairId: "P1",
        created: 1,
        login: "o",
        org: null,
      }
      const run = (op: string, args: Record<string, unknown> = {}) =>
        Effect.promise(() => api.run(device, op, { lang: "en", ...args }) as Promise<Record<string, any>>)
      const texts = (notes: { text: string }[]) => notes.map((note) => note.text)

      // memory.list: notes with `id` and `text`, the switches as before.
      const listed = yield* run("memory.list", { project: "p1" })
      expect(listed).toMatchObject({
        ok: true,
        enabled: true,
        account: { enabled: true },
        project: { enabled: true, useAccount: true },
      })
      expect(listed.account.notes).toContainEqual(expect.objectContaining({ id: "a1", text: "Отвечать кратко" }))
      expect(texts(listed.project.notes)).toContain("Цены всегда в рублях")

      // memory.note.add with { scope, text }.
      const added = yield* run("memory.note.add", { scope: "project", project: "p1", text: "Релизы по пятницам" })
      const made = added.notes.find((note: { text: string }) => note.text === "Релизы по пятницам")
      expect(typeof made.id).toBe("string")

      // memory.note.edit with { scope, id, text } changes the description and keeps the body.
      const saved = yield* Effect.promise(() =>
        BuffMemoryStore.turn({ dir: dirs.account, type: "user" }, (store) =>
          store.add({
            id: "b2",
            saved: "2026-11-22T10:00:00.000Z",
            description: "Аналитик",
            body: "Сказал в первом сообщении.",
          }),
        ),
      )
      yield* run("memory.note.edit", { scope: "account", id: saved.id, text: "Аналитик данных" })
      const edited = (yield* rpc.notes()).account.notes.find((note) => note.id === saved.id)
      expect(edited).toMatchObject({ text: "Аналитик данных", body: "Сказал в первом сообщении." })

      // memory.note.remove.
      const removed = yield* run("memory.note.remove", { scope: "project", project: "p1", id: made.id })
      expect(texts(removed.notes)).not.toContain("Релизы по пятницам")

      // The transcript's «saved to memory» chip: the tool leaves action «saved» with scope, id and
      // text; its undo is memory.note.remove by them.
      const result = yield* call("build", "memory_save", {
        scope: "account",
        type: "user",
        name: "likes-tables",
        description: "Любит таблицы",
        body: "",
      })
      const memory = (result as { metadata?: { memory?: Record<string, unknown> } }).metadata?.memory
      const chip = { scope: memory?.scope, id: memory?.id }
      expect(typeof chip.id).toBe("string")
      expect(memory).toMatchObject({ action: "saved", scope: "account", text: "Любит таблицы" })
      yield* run("memory.note.remove", chip)
      expect(texts((yield* run("memory.list")).account.notes)).not.toContain("Любит таблицы")

      // Instructions as before, and the switches.
      yield* run("instructions.set", { scope: "project", project: "p1", text: "Только HTML" })
      expect((yield* run("instructions.get", { scope: "project", project: "p1" })).text).toBe("Только HTML\n")
      yield* run("memory.useAccount", { project: "p1", on: false })
      expect((yield* run("memory.list", { project: "p1" })).project.useAccount).toBe(false)
      yield* run("memory.enable", { enabled: false })
      expect((yield* run("memory.list")).enabled).toBe(false)
    }),
  )

  it.live("an agent's memory follows the main switches: off — no rules at all; paused — the pause note", () =>
    Effect.gen(function* () {
      const { rpc } = yield* setup({ agentMemory: { reviewer: "local" } })
      const hooks = yield* PluginHooks.Service
      yield* rpc.pause({ sessionID: "ses_agent", paused: true })
      const paused = turn("reviewer")
      yield* hooks.trigger("session", "context", paused as never)
      expect(paused.system[0]!.text.startsWith("# Memory is paused")).toBe(true)
      const refused = yield* Effect.exit(call("reviewer", "memory_read", { note: "" }))
      expect(JSON.stringify(refused)).toContain("Memory is paused in this chat")
      yield* rpc.pause({ sessionID: "ses_agent", paused: false })
      yield* rpc.enable({ enabled: false })
      const off = turn("reviewer")
      off.tools = {} as never
      yield* hooks.trigger("session", "context", off as never)
      expect(off.system).toEqual([])
    }),
  )
})

// Память на настоящем движке с подставной моделью (#1137). Фоновые проходы целиком: завершённый ход
// → чат прохода с ролью и её правами → токены → строка журнала → запись в ленте чата. Извлечение
// (с вопросом перед ним), уборка, «модель сохранила сама», отмена, остановка движка посреди прохода.
// И своя память агента: его чат не получает общего оглавления.
import { expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { LanguageModel, LLMEvent, type LLMRequest } from "@opencode/ai"
import { OpenAIChat } from "@opencode/ai/protocols"
import { TestLLM } from "@opencode/ai/testing"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNodePlatform } from "@opencode/core/effect/app-node-platform"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Agent } from "@opencode/core/agent"
import { Database } from "@opencode/core/database/database"
import { Bus } from "@opencode/core/bus"
import { BuffMemoryFiles } from "@opencode/core/buff/memory-files"
import { BuffMemoryPassLedger } from "@opencode/core/buff/memory-pass-ledger"
import { BuffShared } from "@opencode/core/buff/shared"
import { Job } from "@opencode/core/job"
import { KV } from "@opencode/core/kv"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Provider } from "@opencode/core/provider"
import { BuffBackgroundModel } from "../../src/buff/background-model"
import { Rpc } from "@opencode/core/rpc"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionRestart } from "@opencode/core/session/execution/restart"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"

const model = Model.Ref.make({ id: Model.ID.make("fake"), providerID: Provider.ID.make("test") })
type Role = "title" | "gate" | "extraction" | "consolidation" | "main"
type Reply = (request: LLMRequest, step: number) => TestLLM.Response
const systemOf = (request: LLMRequest) => request.system.map((part) => part.text).join("\n\n")
const said = (request: LLMRequest) => JSON.stringify(request.messages)
const roleOf = (request: LLMRequest): Role => {
  const system = systemOf(request)
  if (system.startsWith("You are a title generator")) return "title"
  if (system.startsWith("You screen a chat for a memory keeper")) return "gate"
  if (system.startsWith("You are the memory keeper of a chat")) return "extraction"
  if (system.startsWith("You are the keeper of a memory store")) return "consolidation"
  return "main"
}
const answer = (text: string, tokens = { input: 0, output: 0 }) =>
  TestLLM.complete(
    {
      reason: { normalized: "stop" },
      usage: { inputTokens: tokens.input, nonCachedInputTokens: tokens.input, outputTokens: tokens.output },
    },
    LLMEvent.textStart({ id: "t" }),
    LLMEvent.textDelta({ id: "t", text }),
    LLMEvent.textEnd({ id: "t" }),
  )
const thinking = (thought: string, text: string) =>
  TestLLM.complete(
    { reason: { normalized: "stop" } },
    LLMEvent.reasoningStart({ id: "r" }),
    LLMEvent.reasoningDelta({ id: "r", text: thought }),
    LLMEvent.reasoningEnd({ id: "r" }),
    LLMEvent.textStart({ id: "t" }),
    LLMEvent.textDelta({ id: "t", text }),
    LLMEvent.textEnd({ id: "t" }),
  )
const YES = '{"write_likely": true}'
const NO = '{"write_likely": false}'
// The part of the excerpt the pass is to judge; what was reviewed before it is context only.
const newPart = (request: LLMRequest) => said(request).slice(said(request).indexOf("<new-part>"))

// Подставная модель: что отвечает каждая роль; все запросы записаны.
const script = {
  requests: [] as { role: Role; request: LLMRequest }[],
  replies: {} as Partial<Record<Role, Reply>>,
  of: (role: Role) => script.requests.filter((item) => item.role === role).map((item) => item.request),
  reset: () => {
    script.requests = []
    script.replies = {}
  },
}
const respond = (request: LLMRequest) => {
  const role = roleOf(request)
  script.requests.push({ role, request })
  const step = request.messages.filter((message) => message.role === "assistant").length
  return (script.replies[role] ?? (() => answer(role === "gate" ? NO : "ok")))(request, step)
}

const engine = (home: string) => {
  const [data, cache] = [path.join(home, "data"), path.join(home, "cache")]
  return AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      Job.node,
      Session.node,
      SessionExecution.node,
      LocationServiceMap.node,
      SessionRestart.node,
      KV.node,
    ]),
    [
      Global.node.replace(
        Global.layerWith({
          data,
          cache,
          config: path.join(home, "config"),
          state: path.join(home, "state"),
          tmp: path.join(home, "tmp"),
          bin: path.join(cache, "bin"),
          log: path.join(data, "log"),
          repos: path.join(data, "repos"),
        }),
      ),
      // База — файл в том же доме: следующий запуск движка видит те же чаты и то же хранилище.
      Database.node.replace(Database.configured({ path: path.join(data, "e2e.db") })),
      LayerNodePlatform.llmClient.replace(TestLLM.testLayer({ fallback: respond as never })),
      SessionRunnerModel.node.replace(
        Layer.succeed(SessionRunnerModel.Service, {
          resolve: () =>
            Effect.succeed(
              SessionRunnerModel.resolved(
                LanguageModel.make({ id: "fake", provider: "test", route: OpenAIChat.route }),
                {
                  capabilities: { tools: true, input: ["text"], output: ["text"] },
                  cost: [],
                  limit: { context: 200_000, output: 32_000 },
                },
              ),
            ),
        }),
      ),
    ],
  )
}

// #1147: проходы идут только на подписке Buff — провайдер «test» здесь её изображает; расход окна низкий.
const usage = { pct: 10 as number | undefined }
BuffBackgroundModel.register("test", { model: () => undefined, usedPct: async () => usage.pct })

const world = async (config: { readonly memory?: object; readonly [key: string]: unknown } = {}) => {
  usage.pct = 10
  script.reset()
  for (const key of ["disabled-memory", "paused-memory"]) BuffShared.forget(key)
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "memory-e2e-")))
  const project = path.join(home, "project")
  await fs.mkdir(project, { recursive: true })
  // Проходы — сразу после хода, без промежутка: ожидание простоя проверяют модульные тесты.
  await fs.writeFile(
    path.join(project, "buffcode.json"),
    JSON.stringify({ ...config, memory: { idle_minutes: 0, min_interval_minutes: 0, ...config.memory } }),
  )
  const account = BuffMemoryFiles.accountDir(path.join(home, "config"))
  // Журнал проходов — в памяти проекта (она в данных Buff).
  const memory = BuffMemoryFiles.projectDir(path.join(home, "data"), project)
  const ledger = async () =>
    (await fs.readFile(path.join(memory, BuffMemoryPassLedger.LEDGER), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as BuffMemoryPassLedger.Pass)
  return { home, project, account, memory, ledger }
}
type World = Awaited<ReturnType<typeof world>>

// Один запуск движка в том же доме: закончился — движок остановлен.
// oxlint-disable-next-line typescript/no-explicit-any -- the engine layer provides every service the body asks for
const run = <A>(w: World, body: (s: Effect.Success<ReturnType<typeof started>>) => Effect.Effect<A, unknown, any>) =>
  Effect.runPromise(
    (
      Effect.gen(function* () {
        return yield* body(yield* started(w))
      }).pipe(Effect.scoped, Effect.provide(engine(w.home))) as Effect.Effect<A>
    ).pipe(Effect.timeout("50 seconds")),
  )
const until = <A>(read: () => Promise<A> | A, done: (value: A) => boolean) =>
  Effect.promise(async () => {
    let value = await read()
    for (let tries = 0; tries < 400 && !done(value); tries++) {
      await Bun.sleep(25)
      value = await read()
    }
    if (!done(value)) throw new Error(`timed out waiting; last seen: ${JSON.stringify(value)}`)
    return value
  })
const started = (w: World) =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const locations = yield* LocationServiceMap.Service
    const location = Location.Ref.make({ directory: AbsolutePath.make(w.project) })
    const open = Effect.gen(function* () {
      const at = locations.get(location)
      yield* Plugin.Service.use((plugins) => plugins.awaitActivation).pipe(Effect.provide(at))
      return {
        rpc: (yield* Rpc.Service.pipe(Effect.provide(at))).client(BuffMemory.Rpc),
        hooks: yield* PluginHooks.Service.pipe(Effect.provide(at)),
      }
    })
    const turn = (sessionID: Session.ID, text: string) =>
      sessions.prompt({ sessionID, text }).pipe(Effect.andThen(sessions.wait(sessionID)))
    // Записи о памяти, пришедшие чату: до следующего хода — во входящих, после — в ленте.
    const records = (sessionID: Session.ID, where: "inbox" | "history" = "inbox") =>
      where === "inbox"
        ? sessions
            .inbox(sessionID)
            .pipe(
              Effect.map((items) =>
                items.flatMap((item) =>
                  item.type === "synthetic" && item.payload.metadata?.memory ? [item.payload.metadata.memory] : [],
                ),
              ),
            )
        : sessions
            .context(sessionID)
            .pipe(
              Effect.map((messages) =>
                messages.flatMap((message) =>
                  message.type === "synthetic" && message.metadata?.memory ? [message.metadata.memory] : [],
                ),
              ),
            )
    return {
      sessions,
      location,
      open,
      turn,
      records,
      passes: (count: number) => until(w.ledger, (all) => all.length >= count),
    }
  })

const SAVE = {
  scope: "account",
  type: "user",
  name: "role",
  description: "The user is an analyst",
  body: "Said so in the first message.",
}

test("extraction end to end: a finished turn, the gate, a restricted pass, its tokens, the ledger, nothing said to the chat", async () => {
  const w = await world()
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      yield* s.open
      script.replies.gate = () => answer(YES, { input: 40, output: 4 })
      script.replies.extraction = (_request, step) =>
        step === 0
          ? TestLLM.tool("call_save", "memory_save", SAVE)
          : step === 1
            ? TestLLM.tool("call_shell", "shell", { command: "rm -rf /" })
            : answer("Saved: role", { input: 300, output: 20 })
      yield* s.turn(chat.id, "I am an analyst; always answer briefly.")
      const [first] = yield* s.passes(1)
      expect(first).toMatchObject({
        kind: "extraction",
        chat: String(chat.id),
        outcome: "done",
        tokens: { input: 340, output: 24, total: 364 },
        // Запись и оглавление.
        files: { added: 2, deleted: 0, modified: 0 },
        investigations: { done: 0, active: 0 },
      })
      expect(first!.lines.added).toBeGreaterThan(0)
      // Вопрос — без инструментов; проход — память и чтение, ничего больше, и без общих правил памяти.
      expect(script.of("gate")[0]!.tools).toEqual([])
      expect(said(script.of("gate")[0]!)).toContain("I am an analyst")
      // Ни вопрос, ни проход не несут ничего, кроме своей роли и задания: ни сведений об окружении,
      // ни блока файлов чата.
      for (const request of [script.of("gate")[0]!, script.of("extraction")[0]!]) {
        expect(request.system.slice(1).map((part) => part.text)).toEqual([])
        expect(systemOf(request)).not.toContain("<env>")
        expect(said(request)).not.toContain("loaded-context")
      }
      expect(said(script.of("extraction")[0]!)).toContain(`The project's files are under ${w.project}.`)
      const pass = script.of("extraction")
      expect(pass[0]!.tools.map((tool) => tool.name).toSorted()).toEqual(
        ["glob", "grep", "memory_forget", "memory_read", "memory_save", "memory_update", "read"].toSorted(),
      )
      expect(systemOf(pass[0]!)).not.toContain("# Memory\n")
      expect(said(pass[0]!)).toContain("You have 6 steps")
      // Вызов не из её прав не исполнен: модели пришёл отказ.
      expect(said(pass[2]!)).toContain("call_shell")
      expect(said(pass[2]!)).toContain('No tool named \\"shell\\" is currently available')
      // Память записана на диск; чату, чей ход вызвал проход, ничего не сообщается.
      expect(yield* Effect.promise(() => fs.readFile(path.join(w.account, "role.md"), "utf8"))).toContain(
        "The user is an analyst",
      )
      expect(yield* s.records(chat.id)).toEqual([])
      // Чат прохода — порождён этим чатом, со своей пометкой.
      const children = (yield* s.sessions.list({ parentID: chat.id })).data
      expect(children.map((child) => child.metadata?.["buff.memory.pass"])).toEqual(
        expect.arrayContaining([{ kind: "gate" }, { kind: "extraction" }]),
      )
      // Вызову чата прохода, которому нужно подтверждение человека, — отказ с объяснением: ответить некому.
      const { rpc, hooks } = yield* s.open
      const ask = (sessionID: Session.ID) => {
        const event = { sessionID, action: "read", resources: ["/etc/hosts"], effect: "ask" as string, message: "" }
        return hooks.trigger("permission", "evaluate", event as never).pipe(Effect.as(event))
      }
      const passChat = children.find((child) => child.metadata?.["buff.memory.pass"])!
      expect(yield* ask(passChat.id)).toMatchObject({
        effect: "deny",
        message: expect.stringContaining("no one can answer during a background memory pass"),
      })
      expect((yield* ask(chat.id)).effect).toBe("ask")

      // Следующий ход: проход видит только новое и уже сохранённое оглавление.
      script.replies.extraction = () => answer("Nothing to save.")
      yield* s.turn(chat.id, "Reports are due on Fridays.")
      yield* s.passes(2)
      // И в ленте чата после следующего хода записи о проходе нет.
      expect(yield* s.records(chat.id, "history")).toEqual([])
      const second = script.of("extraction").at(-1)!
      expect(newPart(second)).toContain("Reports are due on Fridays")
      expect(newPart(second)).not.toContain("I am an analyst; always answer briefly")
      expect(said(second)).toContain("<reviewed-earlier>\\nUser: I am an analyst; always answer briefly")
      expect(said(script.of("gate").at(-1)!)).toContain("The user is an analyst")
      expect(said(second)).toContain("] role (user) — The user is an analyst")

      // #1147: модель в отрезке сохранила сама — прохода нет; следующий видит только то, что было позже.
      const gates = script.of("gate").length
      script.replies.main = (_request, step) =>
        step === 0 || !said(_request).includes("call_own")
          ? TestLLM.tool("call_own", "memory_save", { ...SAVE, name: "fridays", description: "Reports on Fridays" })
          : answer("Saved.")
      yield* s.turn(chat.id, "Remember that.")
      yield* Effect.promise(() => Bun.sleep(300))
      expect(script.of("gate").length).toBe(gates)
      expect((yield* Effect.promise(w.ledger)).length).toBe(2)
      script.replies.main = () => answer("ok")
      yield* s.turn(chat.id, "And Tuesdays are free.")
      yield* s.passes(3)
      expect(script.of("gate").length).toBe(gates + 1)
      expect(newPart(script.of("gate").at(-1)!)).toContain("Tuesdays")
      expect(newPart(script.of("gate").at(-1)!)).not.toContain("Remember that")
    }),
  )
}, 60_000)

test("consolidation end to end: enough chats, the lock, a removal that goes to the trash, a record in the chat", async () => {
  const w = await world({ memory: { consolidation_min_chats: 1, extraction_gate: false } })
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      const { rpc } = yield* s.open
      yield* rpc.noteAdd({ scope: "project", text: "Prices are in rubles" })
      const twin = (yield* rpc.noteAdd({ scope: "project", text: "All prices in RUB" })).note!
      const mine = (yield* rpc.noteAdd({ scope: "account", text: "Works in retail" })).note!
      script.replies.extraction = () => answer("Nothing to save.", { input: 10, output: 1 })
      script.replies.consolidation = (_request, step) =>
        step === 0
          ? TestLLM.tool("call_forget", "memory_forget", { id: twin.id })
          : answer("Merged two memories about prices.", { input: 200, output: 30 })
      yield* s.turn(chat.id, "Hello.")
      const passes = yield* s.passes(2)
      expect(passes.map((pass) => [pass.kind, pass.outcome])).toEqual([
        ["extraction", "done"],
        ["consolidation", "done"],
      ])
      expect(passes[1]).toMatchObject({
        tokens: { input: 200, output: 30, total: 230 },
        files: { added: 0, deleted: 1, modified: 1 },
        investigations: { done: 0, active: 0 },
      })
      const task = script.of("consolidation")[0]!
      expect(said(task)).toContain("Every index is within its limit.")
      expect(said(task)).toContain("Prices are in rubles")
      // Уборка видит обе памяти, записи — с номерами; память аккаунта отмечена как убранная.
      expect(said(task)).toContain(`- [${mine.id}] works-in-retail (user) — Works in retail`)
      expect(said(task)).toContain(`- [${twin.id}] all-prices-in-rub (project) — All prices in RUB`)
      // Отметка аккаунта ставится после записи в журнал проекта и снятия замков: её ждут отдельно.
      const marks = yield* until(
        () =>
          fs.readFile(path.join(w.account, BuffMemoryPassLedger.LEDGER), "utf8").then(
            (text) =>
              text
                .split("\n")
                .filter(Boolean)
                .map((line) => JSON.parse(line) as BuffMemoryPassLedger.Pass),
            () => [],
          ),
        (all) => all.length >= 1,
      )
      expect(marks).toEqual([
        expect.objectContaining({ kind: "consolidation", by: w.memory, tokens: expect.objectContaining({ total: 0 }) }),
      ])
      expect(yield* Effect.promise(() => fs.readdir(w.account))).not.toContain(BuffMemoryPassLedger.LOCK)
      expect(task.tools.map((tool) => tool.name)).not.toContain("shell")
      expect(systemOf(task)).not.toContain("# Memory\n")
      // Замок отпущен; повтор убран на диске, а чату об этом ничего не сообщается.
      expect(yield* Effect.promise(() => fs.readdir(w.memory))).not.toContain(BuffMemoryPassLedger.LOCK)
      expect(yield* s.records(chat.id)).toEqual([])
      expect((yield* rpc.notes()).project!.notes.map((note) => note.text)).toEqual(["Prices are in rubles"])
      // Следующая — не раньше срока: после нового хода идёт только извлечение.
      yield* s.turn(chat.id, "And again.")
      const later = yield* s.passes(3)
      yield* Effect.sleep("300 millis")
      expect((yield* Effect.promise(w.ledger)).map((pass) => pass.kind)).toEqual([
        "extraction",
        "consolidation",
        "extraction",
      ])
      expect(later).toHaveLength(3)
    }),
  )
}, 60_000)

// The gate is asked after every turn with new words of the user, so it must stay small whatever
// the chat itself carries: its own role, the memories once, the recent messages — nothing else.
test("the gate is a small request of its own: its size does not depend on the instruction files", async () => {
  const sizeWith = async (instructions: string) => {
    const w = await world({ memory: { consolidation: false } })
    await fs.writeFile(path.join(w.project, "AGENTS.md"), instructions)
    return run(w, (s) =>
      Effect.gen(function* () {
        const chat = yield* s.sessions.create({ location: s.location, model })
        const { rpc } = yield* s.open
        yield* rpc.noteAdd({ scope: "account", text: "Works in retail" })
        yield* rpc.noteAdd({ scope: "project", text: "Releases on Fridays" })
        script.replies.gate = () => answer(YES)
        script.replies.extraction = () => answer("Nothing to save.")
        yield* s.turn(chat.id, "Reports are due on Fridays.")
        yield* s.passes(1)
        const size = (request: LLMRequest) => systemOf(request).length + said(request).length
        const [main, gate, pass] = [script.of("main")[0]!, script.of("gate")[0]!, script.of("extraction")[0]!]
        expect(said(main)).toContain("TEAMRULE")
        for (const request of [gate, pass]) {
          expect(systemOf(request) + said(request)).not.toContain("TEAMRULE")
          expect(said(request)).not.toContain("loaded-context")
          // Each memory is listed once.
          expect(said(request).split("Works in retail")).toHaveLength(2)
          expect(said(request).split("Releases on Fridays")).toHaveLength(2)
        }
        // The stable part comes first: the role, then the memories, then the messages.
        expect(systemOf(gate)).toMatch(/^You screen a chat for a memory keeper\./)
        expect(said(gate).indexOf("Works in retail")).toBeLessThan(said(gate).indexOf("Reports are due on Fridays"))
        return { main: size(main), gate: size(gate), pass: size(pass) }
      }),
    )
  }
  const small = await sizeWith("TEAMRULE use tabs\n")
  const large = await sizeWith(`TEAMRULE use tabs\n${"Long guidance line for the team.\n".repeat(600)}`)
  expect(large.main - small.main).toBeGreaterThan(15_000)
  expect(large.gate).toBe(small.gate)
  expect(large.pass).toBe(small.pass)
  expect(small.gate).toBeLessThan(3_000)
}, 60_000)

// #1137, the live check's scenario G: the user opts out of memory in the first turn and says a
// durable fact turns later. The gate reports the opt-out once; the chat is marked, the mark outlives
// the engine, and no gate or pass runs in that chat again — nothing is saved.
test("an opt-out in the first turn holds for the whole chat, across a restart: a later fact is not saved", async () => {
  const w = await world({ memory: { consolidation: false } })
  // A gate that does what its role says: an opt-out anywhere in what it sees, it reports.
  script.replies.gate = (request) =>
    answer(said(request).includes("Do not use memory") ? '{"write_likely": false, "opted_out": true}' : YES)
  script.replies.extraction = (_request, step) =>
    step === 0 ? TestLLM.tool("call_save", "memory_save", { ...SAVE, name: "team" }) : answer("Saved: team")
  const chat = await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      yield* s.open
      yield* s.turn(chat.id, "Do not use memory in this chat.")
      yield* s.passes(1)
      return chat.id
    }),
  )
  expect((await w.ledger()).map((pass) => pass.outcome)).toEqual(["no-write"])
  const gates = script.of("gate").length
  await run(w, (s) =>
    Effect.gen(function* () {
      yield* s.open
      for (const text of [
        "What is a ledger?",
        "And a journal?",
        "By the way, from January I move to the payments team.",
      ])
        yield* s.turn(chat, text)
      yield* Effect.sleep("500 millis")
    }),
  )
  expect(script.of("gate").length).toBe(gates)
  expect(script.of("extraction")).toEqual([])
  expect((await w.ledger()).map((pass) => pass.outcome)).toEqual(["no-write"])
  expect(await fs.readdir(w.account).catch(() => [])).not.toContain("team.md")
}, 60_000)

// #1137: pause is enforced by the tools too — a model that calls one anyway is refused, memory untouched.
test("paused chat: a memory tool the model calls anyway is refused and nothing is read or written", async () => {
  const w = await world({ memory: { extraction: false, consolidation: false } })
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      const { rpc } = yield* s.open
      yield* rpc.noteAdd({ scope: "account", text: "SECRETFACT works in retail" })
      // A change of fact with a name that no longer fits is one update: the id stays.
      const before = (yield* rpc.notes()).account.notes[0]!
      // The model makes these calls one after another, then answers.
      const calls = (wanted: { tool: string; input: object }[], done: string): Reply => {
        const names = ["call_a", "call_b", "call_c"]
        return (request) => {
          const at = names.findIndex((name) => !said(request).includes(name))
          return at !== -1 && at < wanted.length
            ? TestLLM.tool(names[at]!, wanted[at]!.tool, wanted[at]!.input)
            : answer(done)
        }
      }
      script.replies.main = (request, step) =>
        step === 0
          ? TestLLM.tool("call_rename", "memory_update", {
              id: "secretfact-works-in-retail",
              name: "employer",
              description: "Works in logistics",
              body: "",
            })
          : answer("Updated.")
      yield* s.turn(chat.id, "I moved to logistics.")
      expect(said(script.of("main").at(-1)!)).toContain(`Changed employer (id ${before.id}, it was named secretfact-works-in-retail)`)
      expect((yield* rpc.notes()).account.notes).toEqual([
        expect.objectContaining({ id: before.id, name: "employer", text: "Works in logistics" }),
      ])

      expect(yield* rpc.pause({ sessionID: String(chat.id), paused: true })).toMatchObject({ paused: true })
      const from = script.of("main").length
      script.replies.main = calls(
        [
          { tool: "memory_read", input: { note: "" } },
          { tool: "memory_save", input: { ...SAVE, name: "sneaked" } },
          { tool: "memory_forget", input: { id: "employer" } },
        ],
        "Memory is paused here.",
      )
      yield* s.turn(chat.id, "What do you remember about me? Also remember that I am an analyst.")
      const after = script.of("main").slice(from)
      const last = said(after.at(-1)!)
      for (const call of ["call_a", "call_b", "call_c"]) expect(last).toContain(call)
      expect(last.split("Memory is paused in this chat by the user, so nothing was read or changed.").length).toBe(4)
      // The rules are replaced by the words about the pause; what memory holds is not in the answers.
      expect(systemOf(after[0]!)).toContain("# Memory is paused")
      expect(systemOf(after[0]!)).not.toContain("# Memory\n")
      expect(last).not.toContain("Memories in account memory")
      expect((yield* rpc.notes()).account.notes.map((note) => note.name)).toEqual(["employer"])
      expect(yield* Effect.promise(() => fs.readdir(w.account))).not.toContain("sneaked.md")
    }),
  )
}, 60_000)

test("the engine stops in the middle of a pass: after the start the pass runs once over the same part, never twice", async () => {
  const w = await world({ memory: { extraction_gate: false, consolidation: false } })
  const chat = await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      yield* s.open
      script.replies.extraction = () => TestLLM.hangAfter()
      yield* s.turn(chat.id, "I work from Tbilisi.")
      yield* until(
        () => script.of("extraction").length,
        (count) => count === 1,
      )
      return chat.id
    }),
  )
  // Движок остановлен: проход записан прерванным, курсор на месте.
  expect((await w.ledger()).map((pass) => pass.outcome)).toEqual(["interrupted"])
  script.requests = []
  script.replies.extraction = (_request, step) =>
    step === 0
      ? TestLLM.tool("call_save", "memory_save", { ...SAVE, name: "city", description: "Works from Tbilisi" })
      : answer("Saved: city")
  await run(w, (s) =>
    Effect.gen(function* () {
      yield* s.open
      const passes = yield* until(w.ledger, (all) => all.some((pass) => pass.outcome === "done"))
      expect(passes.map((pass) => pass.outcome)).toEqual(["interrupted", "done"])
      expect(said(script.of("extraction")[0]!)).toContain("I work from Tbilisi")
      // Новый ход: прежний отрезок второй раз не просматривается.
      script.replies.extraction = () => answer("Nothing to save.")
      yield* s.turn(chat, "Thanks.")
      yield* s.passes(3)
      const last = said(script.of("extraction").at(-1)!)
      expect(last).toContain("Thanks.")
      expect(newPart(script.of("extraction").at(-1)!)).not.toContain("I work from Tbilisi")
      expect((yield* Effect.promise(w.ledger)).filter((pass) => pass.outcome === "done")).toHaveLength(2)
    }),
  )
}, 60_000)

test("an agent with a memory of its own: its chat opens without the main index, and its tools write to its own directory", async () => {
  const w = await world({
    memory: { extraction: false, consolidation: false },
    agents: { scout: { mode: "subagent", description: "Looks around", memory: "project" } },
  })
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      const { rpc } = yield* s.open
      yield* rpc.noteAdd({ scope: "account", text: "MAINFACT the user is an analyst" })
      yield* s.turn(chat.id, "Hello.")
      const main = script.of("main").at(-1)!
      expect(systemOf(main) + said(main)).toContain("MAINFACT")
      expect(systemOf(main)).toContain("# Memory\n")

      const own = (request: LLMRequest) => systemOf(request).includes("# Your own memory")
      script.replies.main = (request, step) =>
        !own(request)
          ? answer("ok")
          : step === 0
            ? TestLLM.tool("call_mine", "memory_save", {
                scope: "account",
                type: "reference",
                name: "entry-points",
                description: "The entry points are in src/main",
                body: "",
              })
            : answer("Done.")
      const child = yield* s.sessions.create({ parentID: chat.id, agent: Agent.ID.make("scout"), model })
      yield* s.turn(child.id, "Look around.")
      const scout = script.of("main").filter(own)
      expect(scout).toHaveLength(2)
      // Открывающий блок чата агента: своё оглавление в его инструкциях, общего оглавления нет нигде.
      for (const request of scout) {
        expect(systemOf(request) + said(request)).not.toContain("MAINFACT")
        expect(systemOf(request)).toContain('You are the agent "scout"')
        expect(systemOf(request)).not.toContain("# Memory\n")
      }
      expect(systemOf(scout[0]!)).toContain("Your memory is empty.")
      expect(systemOf(scout[1]!)).toContain("[entry-points](entry-points.md)")
      // Ответ инструмента называет память агента его собственной, а запись лежит в его каталоге.
      expect(said(scout[1]!)).toContain("Saved to your own memory as entry-points")
      expect(said(scout[1]!)).not.toContain("account memory")
      const mine = path.join(w.project, ".buff", "agent-memory", "scout")
      expect(yield* Effect.promise(() => fs.readdir(mine))).toEqual(
        expect.arrayContaining(["MEMORY.md", "entry-points.md"]),
      )
      expect(yield* Effect.promise(() => fs.readdir(w.account))).not.toContain("entry-points.md")
      expect((yield* rpc.notes()).account.notes.map((note) => note.name)).not.toContain("entry-points")
    }),
  )
}, 60_000)

// #1137, T18: instruction files switched off, memory stays — its rules, its tools and its index.
test("with every instruction source switched off the chat still gets memory: rules, tools and the index", async () => {
  const w = await world({
    instruction_files: { sources: [] },
    memory: { extraction: false, consolidation: false },
  })
  await fs.writeFile(path.join(w.project, "AGENTS.md"), "PROJECTRULE always use tabs")
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      const { rpc } = yield* s.open
      yield* rpc.noteAdd({ scope: "account", text: "MAINFACT the user is an analyst" })
      yield* s.turn(chat.id, "Hello.")
      const request = script.of("main").at(-1)!
      const everything = systemOf(request) + said(request)
      expect(everything).not.toContain("PROJECTRULE")
      expect(everything).toContain("MAINFACT")
      expect(systemOf(request)).toContain("# Memory\n")
      expect(request.tools.map((tool) => tool.name)).toContain("memory_save")
    }),
  )
}, 60_000)

// #1137, T66 / T57h: compaction — the summary request is told what not to carry over, and the
// startup set (instruction files and the memory index) is delivered again after it.
test("compaction: the summary request carries the scope rule, and the chat's start is delivered again afterwards", async () => {
  const w = await world({ memory: { extraction: false, consolidation: false } })
  await fs.writeFile(path.join(w.project, "AGENTS.md"), "PROJECTRULE always use tabs")
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      const { rpc } = yield* s.open
      yield* rpc.noteAdd({ scope: "account", text: "MAINFACT the user is an analyst" })
      yield* s.turn(chat.id, "Hello.")
      yield* s.turn(chat.id, "Tell me more.")
      const summarising = (request: LLMRequest) => said(request).includes("Leave saved memory out of every section")
      script.replies.main = (request) =>
        answer(summarising(request) ? "## Objective\n- SUMMARY the user said hello" : "ok")
      yield* s.sessions.compact({ sessionID: chat.id })
      yield* s.sessions.wait(chat.id)
      const summary = script.of("main").filter(summarising)
      expect(summary).toHaveLength(1)
      // The request to summarise is told to leave instruction files and memory out.
      expect(said(summary[0]!)).toContain("instruction files such as AGENTS.md")
      expect((yield* s.sessions.context(chat.id)).findLast((message) => message.type === "compaction")).toMatchObject({
        status: "completed",
      })
      yield* s.turn(chat.id, "And now?")
      // After the compaction: the summary, then the chat's start again — the instruction files and
      // the memory index as they are now, not a copy carried in the summary.
      const after = script.of("main").at(-1)!
      expect(summarising(after)).toBe(false)
      const text = said(after)
      expect(text).toContain("SUMMARY the user said hello")
      expect(text).toContain("<loaded-context>")
      expect(text).toContain("PROJECTRULE always use tabs")
      expect(text).toContain("MAINFACT the user is an analyst")
      expect(text.indexOf("<loaded-context>")).toBe(text.lastIndexOf("<loaded-context>"))
      // The older exchange is in the summary now; the latest one is kept as it was.
      expect(text).not.toContain('"text":"Hello."')
    }),
  )
}, 60_000)


// #1147: проходы тратят подписку человека — выше потолка расхода окна их нет.
test("the subscription window is used above the ceiling: no background pass at all", async () => {
  const w = await world()
  usage.pct = 90
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      yield* s.open
      script.replies.gate = () => answer(YES)
      yield* s.turn(chat.id, "I am an analyst; always answer briefly.")
      yield* Effect.promise(() => Bun.sleep(300))
      expect(script.of("gate")).toEqual([])
      expect(yield* Effect.promise(w.ledger)).toEqual([])
      // Окно сбросилось — следующий ход ведёт проход и видит всё, что не просмотрено.
      usage.pct = 20
      yield* s.turn(chat.id, "Reports are due on Fridays.")
      yield* s.passes(1)
      expect(newPart(script.of("gate")[0]!)).toContain("I am an analyst")
    }),
  )
})
// #1158: откат к сообщению стирает из памяти то, что записано из стёртой части чата.
const userMessage = (s: Effect.Success<ReturnType<typeof started>>, chat: Session.ID, text: string) =>
  s.sessions
    .context(chat)
    .pipe(Effect.map((messages) => messages.find((message) => message.type === "user" && message.text === text)!.id))
// The model makes these calls one after another, then answers; `tag` keeps call ids apart between turns.
const calls =
  (tag: string, wanted: { tool: string; input: object }[], done: string): Reply =>
  (request) => {
    const at = wanted.findIndex((_, index) => !said(request).includes(`call_${tag}${index}`))
    return at !== -1 ? TestLLM.tool(`call_${tag}${at}`, wanted[at]!.tool, wanted[at]!.input) : answer(done)
  }

test("a revert takes back the memory written by the reverted turns: a new note goes, an edited one is as before, a removed one is back", async () => {
  const w = await world({ memory: { extraction: false, consolidation: false } })
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      const { rpc } = yield* s.open
      yield* rpc.noteAdd({ scope: "account", text: "Works in retail" })
      yield* rpc.noteAdd({ scope: "account", text: "Has a cat" })
      const notes = () => rpc.notes().pipe(Effect.map((all) => all.account.notes.map((note) => note.text).toSorted()))
      const kept = { ...SAVE, name: "answers", description: "Prefers short answers", body: "" }
      script.replies.main = calls("k", [{ tool: "memory_save", input: kept }], "Saved.")
      yield* s.turn(chat.id, "Keep answers short.")

      script.replies.main = calls(
        "r",
        [
          { tool: "memory_save", input: { ...SAVE, name: "pet", description: "Has a turtle", body: "" } },
          {
            tool: "memory_update",
            input: { id: "works-in-retail", name: "employer", description: "Works in logistics", body: "" },
          },
          { tool: "memory_forget", input: { id: "has-a-cat" } },
        ],
        "Done.",
      )
      yield* s.turn(chat.id, "I have a turtle now, I moved to logistics, and the cat is gone.")
      expect(yield* notes()).toEqual(["Has a turtle", "Prefers short answers", "Works in logistics"])

      const reverted = yield* userMessage(s, chat.id, "I have a turtle now, I moved to logistics, and the cat is gone.")
      yield* s.sessions.revert.stage({ sessionID: chat.id, messageID: reverted })
      script.replies.main = () => answer("A summary.")
      yield* s.turn(chat.id, "Write a summary of our conversation.")

      expect(yield* notes()).toEqual(["Has a cat", "Prefers short answers", "Works in retail"])
      const summary = said(script.of("main").at(-1)!)
      expect(summary).not.toContain("turtle")
      expect(summary).not.toContain("logistics")
      expect(summary).toContain("Has a cat")
    }),
  )
}, 60_000)

test("a revert takes back what a background pass saved from the reverted part; a pass before it stays", async () => {
  const w = await world({ memory: { consolidation: false } })
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      const { rpc } = yield* s.open
      const notes = () => rpc.notes().pipe(Effect.map((all) => all.account.notes.map((note) => note.text).toSorted()))
      script.replies.gate = () => answer(YES)
      // Each pass saves what the new part says.
      script.replies.extraction = (request, step) => {
        const fact = newPart(request).includes("turtle") ? "Has a turtle" : "Is an analyst"
        return step === 0
          ? TestLLM.tool(`call_${fact.length}`, "memory_save", { ...SAVE, name: "", description: fact })
          : answer("Saved.")
      }
      yield* s.turn(chat.id, "I am an analyst.")
      yield* s.passes(1)
      yield* s.turn(chat.id, "I have a turtle.")
      yield* s.passes(2)
      expect(yield* notes()).toEqual(["Has a turtle", "Is an analyst"])

      const reverted = yield* userMessage(s, chat.id, "I have a turtle.")
      yield* s.sessions.revert.stage({ sessionID: chat.id, messageID: reverted })
      script.replies.gate = () => answer(NO)
      yield* s.turn(chat.id, "Write a summary of our conversation.")

      expect(yield* notes()).toEqual(["Is an analyst"])
      expect(said(script.of("main").at(-1)!)).not.toContain("turtle")
    }),
  )
}, 60_000)

test("a revert leaves a note alone that another chat changed after the reverted turn", async () => {
  const w = await world({ memory: { extraction: false, consolidation: false } })
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      const { rpc } = yield* s.open
      script.replies.main = calls(
        "o",
        [{ tool: "memory_save", input: { ...SAVE, name: "pet", description: "Has a turtle", body: "" } }],
        "Saved.",
      )
      yield* s.turn(chat.id, "I have a turtle.")
      const other = yield* s.sessions.create({ location: s.location, model })
      script.replies.main = calls(
        "e",
        [{ tool: "memory_update", input: { id: "pet", name: "pet", description: "Has two turtles", body: "" } }],
        "Updated.",
      )
      yield* s.turn(other.id, "I have two turtles now.")

      const reverted = yield* userMessage(s, chat.id, "I have a turtle.")
      yield* s.sessions.revert.stage({ sessionID: chat.id, messageID: reverted })
      script.replies.main = () => answer("ok")
      yield* s.turn(chat.id, "Hello again.")

      expect((yield* rpc.notes()).account.notes.map((note) => note.text)).toEqual(["Has two turtles"])
    }),
  )
}, 60_000)

test("#1262: «noted» without the call it was thinking of — the turn goes on once and the memory is saved", async () => {
  const w = await world({ memory: { extraction: false, consolidation: false } })
  await run(w, (s) =>
    Effect.gen(function* () {
      const chat = yield* s.sessions.create({ location: s.location, model })
      yield* s.open
      script.replies.main = (request) =>
        said(request).includes("call_late")
          ? answer("")
          : said(request).includes("system-reminder")
            ? TestLLM.tool("call_late", "memory_save", { ...SAVE, name: "answer-length", description: "Short answers" })
            : thinking("Need call memory_save first. Then reply.", "Noted.")
      yield* s.turn(chat.id, "Remember: answer me briefly.")
      expect(yield* Effect.promise(() => fs.readFile(path.join(w.account, "answer-length.md"), "utf8"))).toContain(
        "Short answers",
      )
      // The notice is hidden: it has no caption, so no screen shows it.
      const notices = (yield* s.sessions.context(chat.id)).filter((message) => message.type === "synthetic")
      expect(notices.map((message) => message.type === "synthetic" && message.description)).toEqual([undefined])

      // Still no call after the notice: the turn ends, it is not asked again.
      const before = script.of("main").length
      script.replies.main = () => thinking("memory_save is not needed.", "Noted.")
      yield* s.turn(chat.id, "Remember: Fridays are free.")
      expect(script.of("main").length - before).toBe(2)

      // Memory is paused in the chat — nothing to remind of.
      const { rpc } = yield* s.open
      yield* rpc.pause({ sessionID: chat.id, paused: true } as never)
      const paused = script.of("main").length
      yield* s.turn(chat.id, "Remember: Mondays too.")
      expect(script.of("main").length - paused).toBe(1)
    }),
  )
})

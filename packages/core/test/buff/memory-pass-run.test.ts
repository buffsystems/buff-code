// Фоновые проходы памяти в работе (#1137): условия, вопрос перед проходом, окно сообщений, курсор,
// один проход на чат, замок, отмена, остановка движка, запреты прохода — правилами разрешений.
import { expect, test } from "bun:test"
import { Deferred, Effect, Fiber } from "effect"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffMemoryPassLedger } from "../../src/buff/memory-pass-ledger"
import { BuffMemoryPassRoles } from "../../src/buff/memory-pass-roles"
import { BuffMemoryPassRun } from "../../src/buff/memory-pass-run"
import { BuffMemoryPassSeen } from "../../src/buff/memory-pass-seen"
import { BuffMemoryPasses } from "../../src/buff/memory-passes"
import { Permission } from "../../src/permission"

type Message = BuffMemoryPassRun.Message
const user = (id: string, text: string): Message => ({ id, role: "user", text, tools: [] })
const reply = (id: string, text: string, tools: string[] = []): Message => ({ id, role: "assistant", text, tools })

const INDEX = "Project memory — holds in this project only:\n- [n1] a (project) — a\n- [n2] b (project) — b"

const world = async (over: Partial<BuffMemoryPassRun.Deps> = {}) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "memory-run-"))
  const chats: Record<string, Message[]> = { ses_a: [user("m1", "Я аналитик, отвечай кратко"), reply("m2", "Хорошо")] }
  const cursors = new Map<string, string>()
  const optedOut = new Set<string>()
  const owed = new Set<string>()
  const launched: { role: string; parent: string; prompt: string; child: string }[] = []
  const interrupted: string[] = []
  const state = {
    now: 1_000_000,
    memory: "on" as "on" | "off" | "paused" | "read-only",
    settings: BuffMemoryPasses.DEFAULTS,
    /** Ответ на вопрос «есть ли что сохранять». */
    gate: '{"write_likely": true}',
    /** Последняя строка прохода. */
    pass: "Saved: role",
  }
  // Что «модель» прохода делает с каталогом памяти, пока идёт.
  const work: { run: (child: string) => Promise<void> } = { run: async () => undefined }
  const tidied = new Map<string, string>()
  const roleOf = (child: string) => launched.find((item) => item.child === child)!.role
  const deps: BuffMemoryPassRun.Deps = {
    now: () => state.now,
    pid: process.pid,
    settings: () => state.settings,
    memory: () => Effect.succeed(state.memory),
    chat: (id) => Effect.succeed(id in chats ? {} : id === "ses_child" ? { parentID: "ses_a" } : undefined),
    messages: (id) => Effect.succeed(chats[id] ?? []),
    cursor: {
      get: (id) => Effect.sync(() => cursors.get(id)),
      set: (id, at) => Effect.sync(() => void cursors.set(id, at)),
    },
    owed: {
      add: (id) => Effect.sync(() => void owed.add(id)),
      remove: (id) => Effect.sync(() => void owed.delete(id)),
    },
    optedOut: {
      get: (id) => Effect.sync(() => optedOut.has(id)),
      set: (id) => Effect.sync(() => void optedOut.add(id)),
    },
    dirs: [dir],
    directory: "/work/shop",
    index: () => Effect.succeed({ text: INDEX, over: false, memories: 2, dirs: [dir] }),
    chatsSince: { get: () => Effect.succeed([]), add: () => Effect.void, reset: () => Effect.void },
    tidied: {
      get: (at) => Effect.sync(() => tidied.get(at)),
      set: (at, print) => Effect.sync(() => void tidied.set(at, print)),
    },
    launch: (input) =>
      Effect.sync(() => {
        const child = `child_${launched.length + 1}`
        launched.push({ ...input, child })
        return child
      }),
    wait: (child) =>
      Effect.promise(async () => {
        if (roleOf(child) === "gate")
          return { ok: true, tokens: { input: 9, output: 1, cache: 0, total: 10 }, text: state.gate }
        await work.run(child)
        return { ok: true, tokens: { input: 90, output: 10, cache: 5, total: 105 }, text: state.pass }
      }),
    interrupt: (child) => Effect.sync(() => void interrupted.push(child)),
    ...over,
  }
  /** Проход стоит до `until`; ответ — событие «проход начался». */
  const held = (until: Deferred.Deferred<void>) => {
    const begun = Deferred.makeUnsafe<void>()
    work.run = async () => {
      await Effect.runPromise(Deferred.succeed(begun, undefined))
      await Effect.runPromise(Deferred.await(until))
    }
    return begun
  }
  const passes = () => launched.filter((item) => item.role !== "gate")
  return {
    dir,
    chats,
    cursors,
    owed,
    optedOut,
    launched,
    passes,
    interrupted,
    state,
    work,
    held,
    deps,
    tidied,
    run: BuffMemoryPassRun.make(deps),
  }
}
const DONE: BuffMemoryPassLedger.Pass = {
  kind: "consolidation",
  started: 0,
  finished: 0,
  outcome: "done",
  tokens: { input: 0, output: 0, cache: 0, total: 0 },
  files: { added: 0, deleted: 0, modified: 0 },
  lines: { added: 0, deleted: 0 },
  investigations: { done: 0, active: 0 },
}
const ledger = async (dir: string) =>
  (await readFile(path.join(dir, BuffMemoryPassLedger.LEDGER), "utf8").catch(() => ""))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))

test("after a turn the pass gets what was said since the last one, and the cursor moves so it is not processed twice", async () => {
  const w = await world()
  w.work.run = async () => {
    await writeFile(path.join(w.dir, "role.md"), "---\nid: n1\ntype: user\ndescription: Аналитик\n---\n")
  }
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: true })
  // Сначала вопрос, есть ли что сохранять, — с оглавлением и тем же отрезком; затем сам проход.
  expect(w.launched.map((item) => item.role)).toEqual(["gate", "extraction"])
  expect(w.launched[0]!.prompt).toContain("- [n1] a (project) — a")
  expect(w.launched[0]!.prompt).toContain("User: Я аналитик, отвечай кратко")
  // Проход получает то же оглавление — с номерами — и каталог проекта для проверки.
  expect(w.launched[1]!.prompt).toContain("- [n1] a (project) — a")
  expect(w.launched[1]!.prompt).toContain("The project's files are under /work/shop.")
  expect(w.launched[1]).toMatchObject({ role: "extraction", parent: "ses_a" })
  expect(w.launched[1]!.prompt).toContain("User: Я аналитик, отвечай кратко")
  expect(w.launched[1]!.prompt).toContain("Assistant: Хорошо")
  expect(w.launched[1]!.prompt).toContain("You have 6 steps")
  expect(w.cursors.get("ses_a")).toBe("m2")
  expect(w.owed.size).toBe(0)
  // Журнал: полный набор показателей, вопрос и проход вместе.
  expect(await ledger(w.dir)).toEqual([
    expect.objectContaining({
      kind: "extraction",
      chat: "ses_a",
      outcome: "done",
      tokens: { input: 99, output: 11, cache: 5, total: 115 },
      files: { added: 1, deleted: 0, modified: 0 },
      lines: { added: 5, deleted: 0 },
      investigations: { done: 0, active: 0 },
      elapsedMs: 0,
    }),
  ])
  // Тот же ход ещё раз — нового нет.
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: false, why: "nothing-new" })
  w.chats.ses_a!.push(user("m3", "Ещё: отчёты по пятницам"), reply("m4", "Запомню"))
  w.work.run = async () => undefined
  await Effect.runPromise(w.run.afterTurn("ses_a"))
  // Просмотренное раньше видно как контекст, а судить — только новое.
  const second = w.passes()[1]!.prompt
  expect(second).toContain(
    "<reviewed-earlier>\nUser: Я аналитик, отвечай кратко\n\nAssistant: Хорошо\n</reviewed-earlier>",
  )
  expect(second).toContain("<new-part>\nUser: Ещё: отчёты по пятницам\n\nAssistant: Запомню\n</new-part>")
})

test("the gate answers no: no pass, the part is reviewed, the question's tokens are written down", async () => {
  const w = await world()
  w.state.gate = 'Sure. {"write_likely": false}'
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: false, why: "no-write" })
  expect(w.launched.map((item) => item.role)).toEqual(["gate"])
  expect(w.cursors.get("ses_a")).toBe("m2")
  expect(await ledger(w.dir)).toEqual([
    expect.objectContaining({ outcome: "no-write", tokens: { input: 9, output: 1, cache: 0, total: 10 } }),
  ])
  // Ответ не разобрать — проход идёт; вопрос выключен — проход идёт без него.
  expect(BuffMemoryPassRoles.gateAnswer("no idea")).toEqual({ writeLikely: true, optedOut: false })
  expect(BuffMemoryPassRoles.gateAnswer('{ "write_likely" : false }')).toEqual({ writeLikely: false, optedOut: false })
  expect(BuffMemoryPassRoles.gateAnswer('{"write_likely": false, "opted_out": true}')).toEqual({
    writeLikely: false,
    optedOut: true,
  })
  // Отказ от памяти главнее «да».
  expect(BuffMemoryPassRoles.gateAnswer('{"write_likely": true, "opted_out": true}').writeLikely).toBe(false)
  expect(w.optedOut.size).toBe(0)
  w.chats.ses_a!.push(user("m3", "Ещё"), reply("m4", "Да"))
  w.state.settings = { ...BuffMemoryPasses.DEFAULTS, extractionGate: false }
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: true })
  expect(w.launched.map((item) => item.role)).toEqual(["gate", "extraction"])
})

test("no pass: memory off, paused or read-only, a subagent's chat, a turn where the model saved by itself, the switch", async () => {
  const w = await world()
  const why = async () => ((await Effect.runPromise(w.run.afterTurn("ses_a"))) as { why?: string }).why
  for (const memory of ["off", "paused", "read-only"] as const) {
    w.state.memory = memory
    expect(await why()).toBe(`memory-${memory}`)
  }
  w.state.memory = "on"
  expect(await Effect.runPromise(w.run.afterTurn("ses_child"))).toEqual({ ran: false, why: "subagent-chat" })
  w.state.settings = { ...BuffMemoryPasses.DEFAULTS, extraction: false }
  expect(await why()).toBe("switched-off")
  w.state.settings = BuffMemoryPasses.DEFAULTS
  w.chats.ses_a = [user("m1", "Запомни: я аналитик"), reply("m2", "Сохранил", ["memory_save"])]
  expect(await why()).toBe("saved-in-turn")
  // Модель сохранила сама — этот отрезок просмотрен, курсор сдвинут.
  expect(w.cursors.get("ses_a")).toBe("m2")
  expect(w.launched).toHaveLength(0)
})

test("a turn with no new words of the user — the model went on by itself — asks nothing; its text waits for the next turn", async () => {
  const w = await world()
  w.state.gate = '{"write_likely": false}'
  await Effect.runPromise(w.run.afterTurn("ses_a"))
  expect(w.launched).toHaveLength(1)
  w.chats.ses_a!.push(reply("m3", "Продолжаю: собрал отчёт"), reply("m4", ""))
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: false, why: "no-user-text" })
  expect(w.launched).toHaveLength(1)
  expect(w.cursors.get("ses_a")).toBe("m2")
  expect(await ledger(w.dir)).toHaveLength(1)
  // С новыми словами человека вопрос задаётся — и видит то, что модель сказала до них.
  w.chats.ses_a!.push(user("m5", "Отчёты теперь по средам"), reply("m6", "Понял"))
  await Effect.runPromise(w.run.afterTurn("ses_a"))
  expect(w.launched.at(-1)!.prompt).toContain("Assistant: Продолжаю: собрал отчёт")
  expect(w.launched.at(-1)!.prompt).toContain("User: Отчёты теперь по средам")
})

test("one pass per chat at a time; a cancelled pass interrupts its run, is recorded and leaves the cursor", async () => {
  const w = await world()
  const gate = Deferred.makeUnsafe<void>()
  const begun = w.held(gate)
  await Effect.runPromise(
    Effect.gen(function* () {
      const first = yield* Effect.forkChild(w.run.afterTurn("ses_a"))
      yield* Deferred.await(begun)
      expect(yield* w.run.afterTurn("ses_a")).toEqual({ ran: false, why: "already-running" })
      expect(w.run.running()).toEqual(["ses_a"])
      expect(yield* w.run.cancel("ses_a")).toBe(true)
      yield* Fiber.await(first)
    }),
  )
  expect(w.interrupted).toEqual(["child_2"])
  expect(w.cursors.get("ses_a")).toBeUndefined()
  expect((await ledger(w.dir))[0]).toMatchObject({ outcome: "cancelled" })
  // Отменил человек — за чатом ничего не осталось.
  expect(w.owed.size).toBe(0)
  expect(w.run.running()).toEqual([])
  expect(await Effect.runPromise(w.run.cancel("ses_a"))).toBe(false)
})

test("a pass cut short by the engine stopping stays owed to its chat and runs once after the start, never twice", async () => {
  const w = await world()
  const never = Deferred.makeUnsafe<void>()
  const begun = w.held(never)
  await Effect.runPromise(
    Effect.gen(function* () {
      const first = yield* Effect.forkChild(w.run.afterTurn("ses_a"))
      yield* Deferred.await(begun)
      // Движок останавливается: волокно прохода прервано.
      yield* Fiber.interrupt(first)
    }),
  )
  expect((await ledger(w.dir))[0]).toMatchObject({ outcome: "interrupted" })
  expect(w.cursors.get("ses_a")).toBeUndefined()
  expect([...w.owed]).toEqual(["ses_a"])
  // Новый движок с тем же хранилищем: проход идёт по тому же отрезку и закрывает долг.
  const again = BuffMemoryPassRun.make({ ...w.deps })
  w.work.run = async () => undefined
  expect(await Effect.runPromise(again.afterTurn("ses_a"))).toEqual({ ran: true })
  expect(w.passes().at(-1)!.prompt).toContain("Я аналитик")
  expect(w.owed.size).toBe(0)
  expect(w.cursors.get("ses_a")).toBe("m2")
  expect(await Effect.runPromise(again.afterTurn("ses_a"))).toEqual({ ran: false, why: "nothing-new" })
})

test("consolidation waits for enough chats and enough time, takes the lock, and leaves it for nobody else meanwhile", async () => {
  const seen: string[] = []
  const logged: string[] = []
  const w = await world({
    chatsSince: {
      get: () => Effect.sync(() => [...seen]),
      add: (id) => Effect.sync(() => void (seen.includes(id) || seen.push(id))),
      reset: () => Effect.sync(() => void (seen.length = 0)),
    },
    log: (line) => Effect.sync(() => void logged.push(line)),
  })
  w.state.settings = { ...BuffMemoryPasses.DEFAULTS, consolidationMinChats: 2 }
  expect(await Effect.runPromise(w.run.consolidate("ses_a"))).toEqual({ ran: false, why: "few-chats" })
  expect(logged).toEqual(["memory consolidation: 0 chats since the last one, need 2"])
  seen.push("ses_a", "ses_b")
  // Другой движок держит замок.
  const held = await BuffMemoryPassLedger.lock(w.dir, { now: w.state.now, pid: process.pid })
  expect(await Effect.runPromise(w.run.consolidate("ses_a"))).toEqual({ ran: false, why: "locked" })
  await held!.release()
  expect(await Effect.runPromise(w.run.consolidate("ses_a"))).toEqual({ ran: true })
  // Уборке вопрос не предшествует.
  expect(w.launched.map((item) => item.role)).toEqual(["consolidation"])
  expect(w.launched.at(-1)!.prompt).toContain("- [n1] a (project) — a")
  expect(w.launched.at(-1)!.prompt).toContain("Every index is within its limit.")
  expect(w.launched.at(-1)!.prompt).toContain("The project's files are under /work/shop.")
  expect(seen).toEqual([])
  expect((await ledger(w.dir)).at(-1)).toMatchObject({ kind: "consolidation", outcome: "done" })
  // Замок отпущен; следующая — не раньше срока.
  expect(await BuffMemoryPassLedger.lock(w.dir, { now: w.state.now, pid: process.pid })).toBeDefined()
  seen.push("ses_a", "ses_b")
  expect(await Effect.runPromise(w.run.consolidate("ses_a"))).toMatchObject({ ran: false })
})

test("#1147: consolidation runs only when the memory changed since the last one", async () => {
  const w = await world()
  w.state.settings = { ...BuffMemoryPasses.DEFAULTS, consolidationMinChats: 0, consolidationMinHours: 1 }
  await writeFile(path.join(w.dir, "a.md"), "---\nname: a\n---\nfirst\n")
  expect(await Effect.runPromise(w.run.consolidate("ses_a"))).toEqual({ ran: true })
  // Ничего не менялось: сутки спустя уборки нет.
  w.state.now += 48 * 3_600_000
  expect(await Effect.runPromise(w.run.consolidate("ses_a"))).toEqual({ ran: false, why: "unchanged" })
  // Запись поменялась — уборка идёт.
  await writeFile(path.join(w.dir, "a.md"), "---\nname: a\n---\nsecond\n")
  expect(await Effect.runPromise(w.run.consolidate("ses_a"))).toEqual({ ran: true })
  expect(w.passes().length).toBe(2)
})

test("consolidation covers the account's memory too: due by its own ledger and chats, under its own lock, marked as tidied", async () => {
  const account = await mkdtemp(path.join(os.tmpdir(), "memory-run-account-"))
  const since: Record<string, string[]> = {}
  const w = await world()
  const deps: BuffMemoryPassRun.Deps = {
    ...w.deps,
    dirs: [w.dir, account],
    index: () => Effect.succeed({ text: INDEX, over: false, memories: 2, dirs: [w.dir, account] }),
    chatsSince: {
      get: (dir) => Effect.sync(() => since[dir] ?? []),
      add: (id) =>
        Effect.sync(() => void [w.dir, account].forEach((dir) => (since[dir] = [...(since[dir] ?? []), id]))),
      reset: (dirs) => Effect.sync(() => void dirs.forEach((dir) => (since[dir] = []))),
    },
  }
  w.state.settings = { ...BuffMemoryPasses.DEFAULTS, consolidationMinChats: 2 }
  const run = BuffMemoryPassRun.make(deps)
  // The project was tidied a moment ago and saw one chat; the account has seen two chats (from other projects) and was never tidied.
  await BuffMemoryPassLedger.record(w.dir, { ...DONE, started: w.state.now - 10, finished: w.state.now - 5 })
  since[w.dir] = ["ses_a"]
  since[account] = ["ses_x", "ses_y"]
  // Another engine (another project) is tidying the account's memory right now.
  const held = await BuffMemoryPassLedger.lock(account, { now: w.state.now, pid: process.pid })
  expect(await Effect.runPromise(run.consolidate("ses_a"))).toEqual({ ran: false, why: "locked" })
  // The lock of the project's directory taken on the way was given back.
  const free = await BuffMemoryPassLedger.lock(w.dir, { now: w.state.now, pid: process.pid })
  expect(free).toBeDefined()
  await free!.release()
  await held!.release()
  expect(await Effect.runPromise(run.consolidate("ses_a"))).toEqual({ ran: true })
  // The pass is written once, with its cost, where the chat's project keeps its ledger; the account's
  // ledger gets a mark with no cost, so its own clock starts again and nothing is counted twice.
  expect((await ledger(w.dir)).at(-1)).toMatchObject({ kind: "consolidation", outcome: "done", tokens: { total: 105 } })
  expect(await ledger(account)).toEqual([
    expect.objectContaining({
      kind: "consolidation",
      outcome: "done",
      by: w.dir,
      tokens: { input: 0, output: 0, cache: 0, total: 0 },
    }),
  ])
  const summed = await BuffMemoryPassLedger.summary(account)
  expect(summed.consolidation).toEqual({ passes: 0, tokens: { input: 0, output: 0, cache: 0, total: 0 } })
  expect(summed.lastConsolidation).toBe(w.state.now)
  expect(since).toEqual({ [w.dir]: [], [account]: [] })
  // Neither is due now.
  since[w.dir] = ["ses_a", "ses_b"]
  since[account] = ["ses_a", "ses_b"]
  expect(await Effect.runPromise(run.consolidate("ses_a"))).toEqual({ ran: false, why: "too-soon" })
})

test("a pass may use memory and read-only inspection — nothing else, whatever other rules say before it", () => {
  // Правила прохода идут последними (правила чата прохода), поэтому чужое «разрешить» их не отменяет.
  const rules = Permission.merge([{ action: "*", resource: "*", effect: "allow" }], BuffMemoryPassRoles.RULES)
  const verdict = (action: string, resource = "*") => Permission.evaluate(action, resource, rules).effect
  for (const action of ["memory_read", "memory_save", "memory_update", "memory_forget", "read", "glob", "grep"])
    expect(verdict(action)).toBe("allow")
  const others = [
    "shell",
    "edit",
    "write",
    "patch",
    "webfetch",
    "websearch",
    "subagent",
    "question",
    "execute",
    "github_create_issue",
    "connection_save",
    "buff_connection_save",
    "external_directory",
    "skill",
  ]
  for (const action of others) expect(verdict(action)).toBe("deny")
  expect(verdict("read", "/project/.env")).toBe("deny")
  // У вопроса перед проходом инструментов нет вовсе.
  const gate = Permission.merge([{ action: "*", resource: "*", effect: "allow" }], BuffMemoryPassRoles.GATE_RULES)
  for (const action of [...others, "memory_save", "read"])
    expect(Permission.evaluate(action, "*", gate).effect).toBe("deny")
})

test("the pass is given the most recent messages: a window of messages first, a budget of characters second", () => {
  const messages = [user("m1", "a".repeat(50)), reply("m2", "b".repeat(50)), user("m3", "конец")]
  const byChars = BuffMemoryPassSeen.excerpt(messages, 0, { messages: 20, chars: 60 })
  expect(byChars).toBe("<new-part>\nUser: конец\n</new-part>")
  const byCount = BuffMemoryPassSeen.excerpt(messages, 0, { messages: 2, chars: 10_000 })
  expect(byCount).toBe(`<new-part>\nAssistant: ${"b".repeat(50)}\n\nUser: конец\n</new-part>`)
  // The window spans the reviewed part too: it comes first, marked, and the new part after it.
  const split = BuffMemoryPassSeen.excerpt(messages, 2, { messages: 2, chars: 10_000 })
  expect(split).toBe(
    `<reviewed-earlier>\nAssistant: ${"b".repeat(50)}\n</reviewed-earlier>\n\n<new-part>\nUser: конец\n</new-part>`,
  )
  // Nothing new with text — no new part; the characters go to the newest messages first.
  expect(BuffMemoryPassSeen.excerpt(messages, 3, { messages: 20, chars: 60 })).toBe(
    "<reviewed-earlier>\nUser: конец\n</reviewed-earlier>",
  )
})

// The live check's scenario G: the user opts out in the first turn and says a durable fact later.
test("the user opted out of memory in this chat: the gate says so once, and no pass runs in the chat after that", async () => {
  const w = await world()
  w.chats.ses_a = [user("m1", "Не используй память в этом чате."), reply("m2", "Хорошо, не буду.")]
  w.state.gate = '{"write_likely": false, "opted_out": true}'
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: false, why: "no-write" })
  expect([...w.optedOut]).toEqual(["ses_a"])
  expect(w.cursors.get("ses_a")).toBe("m2")
  // Turn 5: a durable fact. Neither the gate nor the pass is asked, whatever they would answer.
  w.state.gate = '{"write_likely": true}'
  w.chats.ses_a!.push(
    ...[3, 5, 7].flatMap((n) => [user(`m${n}`, `Вопрос ${n}`), reply(`m${n + 1}`, `Ответ ${n}`)]),
    user("m9", "Кстати, с января я перехожу в команду платежей."),
    reply("m10", "Понял."),
  )
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: false, why: "opted-out" })
  expect(w.launched.map((item) => item.role)).toEqual(["gate"])
  expect(await ledger(w.dir)).toHaveLength(1)
})

test("an opt-out said earlier is in the window the gate sees, marked as reviewed; a pass that reports one stops the chat's passes too", async () => {
  const w = await world()
  // The opt-out turn passed without a review (the model saved in it), so only the window carries it.
  w.chats.ses_a = [user("m1", "Не используй память в этом чате."), reply("m2", "Хорошо", ["memory_forget"])]
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: false, why: "saved-in-turn" })
  w.chats.ses_a!.push(user("m3", "С января я в команде платежей."), reply("m4", "Понял."))
  w.state.settings = { ...BuffMemoryPasses.DEFAULTS, extractionGate: false }
  w.state.pass = "Opted out."
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: true })
  const prompt = w.launched[0]!.prompt
  expect(prompt).toContain("<reviewed-earlier>\nUser: Не используй память в этом чате.")
  expect(prompt.indexOf("Не используй память")).toBeLessThan(prompt.indexOf("<new-part>\nUser: С января"))
  expect([...w.optedOut]).toEqual(["ses_a"])
  w.chats.ses_a!.push(user("m5", "Ещё факт"), reply("m6", "Да"))
  expect(await Effect.runPromise(w.run.afterTurn("ses_a"))).toEqual({ ran: false, why: "opted-out" })
  expect(BuffMemoryPassRoles.passOptedOut("Nothing to save.")).toBe(false)
  expect(BuffMemoryPassRoles.passOptedOut("I looked.\nOpted out.")).toBe(true)
})


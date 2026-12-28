import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { LLMEvent } from "@opencode/ai"
import { Effect, Fiber, Stream } from "effect"
import { KV } from "@opencode/core/kv"
import { ClaudeEngine } from "../../../src/buff/claude/engine"
import { ClaudeProtocol } from "../../../src/buff/claude/protocol"

// #1174: движок против подставного `claude`, который проигрывает записанный ход.
let dir: string
const before = process.env.BUFF_CLAUDE_BIN
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "buff-claude-"))
  const bin = path.join(dir, "claude")
  await writeFile(bin, `#!/bin/sh\nexec ${process.execPath} ${path.join(import.meta.dir, "fake-claude.ts")} "$@"\n`)
  await chmod(bin, 0o755)
  process.env.BUFF_CLAUDE_BIN = bin
})
afterAll(async () => {
  if (before === undefined) delete process.env.BUFF_CLAUDE_BIN
  else process.env.BUFF_CLAUDE_BIN = before
  await rm(dir, { recursive: true, force: true })
})

/** Что движок записал: сессия Claude Code → чат. */
const kept = new Map<string, unknown>()
const kv = KV.Service.of({
  get: (key) => Effect.sync(() => kept.get(key) as KV.Value | undefined),
  set: (key, value) => Effect.sync(() => void kept.set(key, value)),
  remove: (key) => Effect.sync(() => void kept.delete(key)),
  scan: () => Effect.succeed({ entries: [] }),
})

const run = <A>(body: (engine: ClaudeEngine.Interface) => Effect.Effect<A, unknown>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* body(yield* ClaudeEngine.Service)
    }).pipe(
      Effect.provide(ClaudeEngine.layer),
      Effect.provideService(KV.Service, kv),
      Effect.scoped,
    ) as Effect.Effect<A>,
  )

const input = (asked: string[], messages: string[]): ClaudeEngine.StepInput => ({
  sessionID: "ses_test",
  cwd: os.tmpdir(),
  model: "haiku",
  messages: messages.map((text) => [{ type: "text", text }]),
  metadataKey: "anthropic",
  handlers: {
    permit: (request) =>
      Effect.sync(() => {
        asked.push(request.tool_name)
        return ClaudeProtocol.allow(request.input)
      }),
    tools: { list: Effect.succeed([]), call: () => Effect.succeed({ content: [], error: false }) },
  },
})

const collect = (stream: Stream.Stream<LLMEvent, unknown>) =>
  Stream.runCollect(stream).pipe(Effect.map((chunk) => Array.from(chunk)))

/** Ход до его последнего ответа: оба инструмента исполнены, итога ещё нет. */
const tools = (engine: ClaudeEngine.Interface, sessionID: string) =>
  Effect.gen(function* () {
    for (const messages of [["жди"], []]) {
      const events = yield* collect(engine.step({ ...input([], messages), sessionID }))
      const call = events.find((event) => event.type === "tool-call")
      yield* engine.result(sessionID, call?.type === "tool-call" ? call.id : "")
    }
  })

describe("движок Claude Code", () => {
  test("ход из трёх ответов модели — три шага; результаты инструментов приходят между шагами", async () => {
    await run((engine) =>
      Effect.gen(function* () {
        const asked: string[] = []
        const first = yield* collect(engine.step(input(asked, ["сделай"])))
        expect(first.map((event) => event.type)).toEqual([
          "tool-input-start",
          "tool-input-end",
          "tool-call",
          "step-finish",
        ])
        const call = first.find((event) => event.type === "tool-call")!
        expect(call).toMatchObject({ name: "write" })
        const finish = first.at(-1)!
        if (finish.type !== "step-finish") throw new Error("no finish")
        expect(finish.reason.normalized).toBe("tool-calls")
        // Якорь шага: сессия Claude Code, её сообщение и чат-владелец.
        expect(finish.providerMetadata?.anthropic).toMatchObject({ owner: "ses_test" })
        expect(typeof finish.providerMetadata?.anthropic?.uuid).toBe("string")
        // #1253: сессия записана за чатом — импорт не примет её за чужую.
        expect(kept.get(`buff.claudeOwn.${finish.providerMetadata?.anthropic?.session}`)).toBe("ses_test")

        const written = yield* engine.result("ses_test", call.type === "tool-call" ? call.id : "")
        expect(written.error).toBe(false)
        expect(asked).toEqual(["Write"])

        const second = yield* collect(engine.step(input(asked, [])))
        const shell = second.find((event) => event.type === "tool-call")!
        expect(shell).toMatchObject({ name: "shell" })
        expect((yield* engine.result("ses_test", shell.type === "tool-call" ? shell.id : "")).content).toEqual([
          { type: "text", text: "hi" },
        ])

        const third = yield* collect(engine.step(input(asked, [])))
        expect(third.map((event) => event.type)).toContain("text-delta")
        const last = third.at(-1)!
        expect(last.type === "step-finish" && last.reason.normalized).toBe("stop")
        // Лимит подписки пришёл с ходом.
        expect(Object.keys(yield* engine.limits)).toContain("seven_day")
      }),
    )
  }, 30_000)

  // #1298: сообщение, пришедшее на конец хода, Claude Code откладывает и отвечает на него следующим
  // ходом. Чат закрывал свой ход на итоге первого, и этот ответ в него не попадал.
  test("ответ на сообщение, отложенное до конца хода, приходит в тот же ход чата", async () => {
    await run((engine) =>
      Effect.gen(function* () {
        const at = { sessionID: "ses_late" }
        yield* tools(engine, at.sessionID)
        const last = yield* collect(engine.step({ ...input([], ["и ещё"]), ...at }))
        const said = last.flatMap((event) => (event.type === "text-delta" ? [event.text] : [])).join("")
        expect(said).toContain("LATE ANSWER")
        expect(last.filter((event) => event.type === "step-finish")).toHaveLength(1)
        // Всё прочитано: продолжать нечего.
        expect(yield* engine.unread("ses_late", 0)).toBe(false)
        yield* engine.close("ses_late")
      }),
    )
  }, 30_000)

  test("остановка останавливает и ход, которым Claude Code ответил бы на отложенное сообщение", async () => {
    await run((engine) =>
      Effect.gen(function* () {
        const at = { sessionID: "ses_late_stop" }
        yield* tools(engine, at.sessionID)
        const second = yield* collect(engine.step({ ...input([], ["и ещё"]), ...at })).pipe(Effect.forkChild)
        yield* Effect.sleep("50 millis")
        yield* Fiber.interrupt(second)
        yield* Effect.sleep("500 millis")
        expect(yield* engine.unread("ses_late_stop", 0)).toBe(false)
        const idle = yield* collect(engine.step({ ...input([], []), ...at })).pipe(Effect.flip)
        expect(String(idle)).toContain("no turn to continue")
        yield* engine.close("ses_late_stop")
      }),
    )
  }, 30_000)

  test("без нового сообщения и без идущего хода шагу нечего продолжать", async () => {
    await run((engine) =>
      Effect.gen(function* () {
        const failed = yield* collect(engine.step({ ...input([], []), sessionID: "ses_empty" })).pipe(Effect.flip)
        expect(String(failed)).toContain("no turn to continue")
      }),
    )
  }, 30_000)

  test("прерванный шаг останавливает ход Claude Code, и чат принимает следующее сообщение", async () => {
    await run((engine) =>
      Effect.gen(function* () {
        const asked: string[] = []
        // Первый ход целиком.
        const first = yield* collect(engine.step({ ...input(asked, ["раз"]), sessionID: "ses_stop" }))
        const call = first.find((event) => event.type === "tool-call")!
        yield* engine.result("ses_stop", call.type === "tool-call" ? call.id : "")
        yield* collect(engine.step({ ...input(asked, []), sessionID: "ses_stop" }))
        const last = (yield* collect(engine.step({ ...input(asked, []), sessionID: "ses_stop" }))).at(-1)!
        // История стоит на последнем шаге — процесс остаётся тот же; второй ход прерывается на середине.
        const anchor = ClaudeEngine.anchor(last.type === "step-finish" ? last.providerMetadata?.anthropic : undefined)
        expect(anchor?.owner).toBe("ses_stop")
        const running = yield* collect(engine.step({ ...input(asked, ["два"]), sessionID: "ses_stop", anchor })).pipe(
          Effect.forkChild,
        )
        yield* Effect.sleep("300 millis")
        yield* Fiber.interrupt(running)
        // Ход остановлен и дочитан: продолжать нечего, процесс жив и ждёт сообщения.
        const idle = yield* collect(engine.step({ ...input(asked, []), sessionID: "ses_stop", anchor })).pipe(
          Effect.flip,
        )
        expect(String(idle)).toContain("no turn to continue")
        yield* engine.close("ses_stop")
      }),
    )
  }, 30_000)
})

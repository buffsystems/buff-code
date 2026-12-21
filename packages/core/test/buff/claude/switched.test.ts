import { afterAll, beforeAll, expect } from "bun:test"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ClaudeSwitch } from "@opencode/core/buff/claude/switched"
import { BuffShared } from "@opencode/core/buff/shared"
import { ClaudeStatus } from "@opencode/core/buff/claude/status"
import { Config } from "@opencode/core/config"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ClaudeCodePlugin } from "@opencode/core/plugin/provider/claude-code"
import { Provider } from "@opencode/core/provider"
import { Effect, Layer } from "effect"
import { testEffect } from "../../lib/effect"
import { PluginTestLayer } from "../../plugin/fixture"

// #1203: выключенный Claude Code не даёт моделей, и его не запускают; включённый — снова в списке.
let dir: string
const before = process.env.BUFF_CLAUDE_BIN
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "buff-claude-off-"))
  const bin = path.join(dir, "claude")
  const script = `
import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"
appendFileSync(${JSON.stringify(path.join(dir, "calls"))}, "x")
const say = (id, response) => console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: id, response } }))
if (process.argv.includes("auth")) console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }))
else for await (const line of createInterface({ input: process.stdin })) {
  const id = JSON.parse(line).request_id
  say(id, id === "models" ? { models: [{ value: "haiku", displayName: "Haiku", description: "Fast" }] } : {})
}
`
  await writeFile(path.join(dir, "claude.ts"), script)
  await writeFile(bin, `#!/bin/sh\nexec ${process.execPath} ${path.join(dir, "claude.ts")} "$@"\n`)
  await chmod(bin, 0o755)
  process.env.BUFF_CLAUDE_BIN = bin
})
afterAll(async () => {
  if (before === undefined) delete process.env.BUFF_CLAUDE_BIN
  else process.env.BUFF_CLAUDE_BIN = before
  BuffShared.forget(ClaudeSwitch.KEY)
  await rm(dir, { recursive: true, force: true })
})

const calls = () => readFile(path.join(dir, "calls"), "utf8").then((text) => text.length, () => 0)
const it = testEffect(Layer.merge(PluginTestLayer, Config.testLayer()))

it.live("off: no models and no claude started; on again: the models are back", () =>
  Effect.gen(function* () {
    BuffShared.forget(ClaudeSwitch.KEY)
    // An answer from before it was installed is still fresh: switching on must ask again.
    const bin = process.env.BUFF_CLAUDE_BIN
    process.env.BUFF_CLAUDE_BIN = path.join(dir, "none")
    yield* ClaudeStatus.ask(0)
    process.env.BUFF_CLAUDE_BIN = bin
    const providers = yield* Provider.Service
    const listed = providers.available().pipe(Effect.map((all) => all.some((item) => String(item.id) === "claude-code")))
    const chosen = yield* ClaudeSwitch.open(Effect.void)
    yield* chosen.set(false)
    yield* ClaudeCodePlugin.effect(yield* PluginHost.make(yield* Plugin.Service, ClaudeCodePlugin.id))
    yield* Effect.sleep("300 millis")
    expect(yield* listed).toBe(false)
    expect(yield* Effect.promise(calls)).toBe(0)

    yield* chosen.set(true)
    yield* eventually(listed)
    expect(yield* Effect.promise(calls)).toBeGreaterThan(0)

    yield* chosen.set(false)
    expect(yield* listed).toBe(false)
  }),
  60_000,
)

function eventually(effect: Effect.Effect<boolean>, remaining = 4000): Effect.Effect<void> {
  return Effect.gen(function* () {
    if (yield* effect) return
    if (remaining === 0) throw new Error("Claude Code did not come back to the list")
    yield* Effect.sleep("10 millis")
    yield* eventually(effect, remaining - 1)
  })
}

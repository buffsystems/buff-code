import { expect, test } from "bun:test"
import { type Renderable, ScrollBoxRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect, FileSystem } from "effect"
import { Global } from "@opencode/util/global"
import { pinnedShift } from "../src/routes/session/pinned-head"
import { createEventStream, createFetch, directory, json } from "./fixture/tui-client"
import { tmpdir } from "./fixture/fixture"

test("the head stands at its place, then at the top of the view, then at the group's end", () => {
  const at = (scrollTop: number) => pinnedShift({ scrollTop, top: 10, height: 40, head: 1 })
  expect(at(0)).toBe(0)
  expect(at(10)).toBe(0)
  expect(at(25)).toBe(15)
  expect(at(200)).toBe(39)
})

const READS = 60
/** Кадр догоняет ленту не сразу: условие ждут, а не читают один раз. */
async function until(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(50)
  expect(condition()).toBe(true)
}
const tool = (index: number) => ({
  type: "tool",
  id: `call-${index}`,
  name: "read",
  state: {
    status: "completed",
    input: { path: `file-${String(index).padStart(2, "0")}.ts` },
    content: [{ type: "text", text: "" }],
    structured: {},
  },
  time: { created: 2, ran: 2, completed: 3 },
})
const reasoning = {
  type: "reasoning",
  id: "reasoning-0",
  text: Array.from({ length: READS }, (_, index) => `Thought line ${index}`).join("\n\n"),
  time: { created: 2, completed: 3 },
}

// #1216: раскрытую группу сворачивают из середины — её строка держится у верхнего края ленты.
test.skipIf(process.platform === "win32").each([
  { kind: "exploration", content: Array.from({ length: READS }, (_, index) => tool(index)), head: "60 чтений" },
  { kind: "reasoning", content: [reasoning], head: "Обдумано" },
])("an opened $kind group folds from its middle by its pinned head", async ({ content, head }) => {
  await using state = await tmpdir()
  const setup = await createTestRenderer({ width: 100, height: 30, useThread: false, kittyKeyboard: true })
  setup.renderer.start()
  const session = {
    id: "ses_pinned",
    title: "Pinned head fixture",
    projectID: "project",
    location: { directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
  }
  const messages = [
    { id: "message-0", type: "user", text: "Question", time: { created: 1 } },
    {
      id: "message-1",
      type: "assistant",
      agent: "build",
      model: { id: "model", providerID: "provider" },
      content: [...content, { type: "text", id: "text-0", text: "Answer" }],
      time: { created: 2, completed: 4 },
    },
    ...Array.from({ length: 30 }, (_, index) => ({
      id: `message-2${String(index).padStart(2, "0")}`,
      type: "user",
      text: `Later message ${index}`,
      time: { created: 5 + index },
    })),
  ]
  const calls = createFetch((url) => {
    if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
    if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
    if (url.pathname === `/api/session/${session.id}/message`) return json({ data: messages.toReversed(), cursor: {} })
    if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [] })
    if (url.pathname === `/api/session/${session.id}/permission`) return json({ data: [] })
    return undefined
  }, createEventStream())
  const server = Bun.serve({ port: 0, idleTimeout: 0, fetch: (request) => calls.fetch(request) })
  const { run } = await import("../src/app")
  const task = Effect.runPromise(
    run({
      app: { name: "test", version: "test", channel: "test" },
      server: { endpoint: { url: server.url.toString() } },
      config: {
        get: async () => ({ animations: false, tabs: { enabled: false }, session: { thinking: "hide" } }),
        update: async () => ({}),
      },
      packages: { prepare: async () => ({ directory: "" }) },
      args: { sessionID: session.id },
      terminalHandoff: async () => ({ renderer: setup.renderer, mode: "dark", complete: () => {} }),
      log: () => {},
    }).pipe(Effect.provide(Global.layerWith({ state: state.path })), Effect.provide(FileSystem.layerNoop({}))),
  )
  try {
    await setup.waitForFrame((frame) => frame.includes("Later message 29"))
    const find = (root: Renderable): ScrollBoxRenderable | undefined =>
      root instanceof ScrollBoxRenderable && root.getRenderable("message-229")
        ? root
        : root.getChildren().map(find).find(Boolean)
    const scroll = find(setup.renderer.root)
    if (!scroll) throw new Error("Session scrollbox not found")
    const lines = () => setup.captureCharFrame().split("\n")
    const rowOf = () => lines().findIndex((line) => line.includes(head))
    scroll.scrollTo(0)
    await setup.waitForVisualIdle()
    scroll.scrollTo(0)
    await until(() => rowOf() > scroll.viewport.y)
    const folded = scroll.scrollHeight
    await setup.mockMouse.click(scroll.viewport.x + 5, rowOf())
    await until(() => scroll.scrollHeight > folded + READS / 2)

    scroll.scrollTo(30)
    await until(() => rowOf() === scroll.viewport.y && scroll.scrollTop === 30)
    await setup.mockMouse.click(scroll.viewport.x + 5, scroll.viewport.y)
    await until(() => scroll.scrollHeight === folded)
    await until(() => rowOf() === scroll.viewport.y && lines().some((line) => line.includes("Answer")))
  } finally {
    setup.renderer.destroy()
    await task
    await server.stop()
  }
})

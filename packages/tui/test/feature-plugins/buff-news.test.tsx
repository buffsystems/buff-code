/** @jsxImportSource @opentui/solid */
// #978: /letters in the console: the address is asked again until it looks like one, and a
// subscription is turned off and on from its own menu.
import { afterEach, expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import type { Context } from "@opencode/plugin/tui/context"
import { letters, NewsLine } from "../../src/feature-plugins/buff/news"
import { adoptLocale } from "../../src/feature-plugins/buff/locale-state"

afterEach(() => adoptLocale("ru"))

const color = RGBA.fromInts(200, 200, 200)

function rig(status: Record<string, unknown>, answers: { typed?: string[]; picked?: string; results?: string[] } = {}) {
  const said: unknown[] = []
  const shown: string[] = []
  const typed = [...(answers.typed ?? [])]
  const results = [...(answers.results ?? ["sent"])]
  const context = {
    location: { directory: "/x" },
    client: {
      rpc: () => ({
        status: async () => ({ open: true, state: "none", email: null, suggest: null, policy: "", ...status }),
        ask: async (input: unknown) => (said.push(input), { result: results.shift() }),
        switch: async (input: unknown) => (said.push(input), {}),
      }),
    },
    ui: {
      toast: { show: (toast: { message: string }) => void shown.push(toast.message) },
      dialog: {
        clear: () => undefined,
        prompt: async (options: { description: string; value: string }) => {
          shown.push(options.description.split("\n\n")[0], `value: ${options.value}`)
          return typed.shift()
        },
        alert: async (options: { message: string }) => void shown.push(options.message),
        select: async (options: { title: string; options: { value: string }[] }) => {
          shown.push(options.title, options.options.map((one) => one.value).join(","))
          return answers.picked
        },
      },
    },
  } as unknown as Context
  return { context, said, shown }
}

test("a wrong address is asked again with what is wrong; the account's one is filled in", async () => {
  adoptLocale("en")
  const r = rig({ suggest: "ivan@example.com" }, { typed: ["ivan", "ivan@example.com"], results: ["bad", "sent"] })
  await letters(r.context)
  expect(r.said).toEqual([
    { email: "ivan", source: "console" },
    { email: "ivan@example.com", source: "console" },
  ])
  expect(r.shown[1]).toBe("value: ivan@example.com")
  expect(r.shown[2]).toContain("does not look like an email")
  expect(r.shown.at(-1)).toContain("We sent a letter to ivan@example.com.")
})

test("nothing typed — nothing asked", async () => {
  const r = rig({}, { typed: [] })
  await letters(r.context)
  expect(r.said).toEqual([])
})

test("an active subscription is turned off, one left is turned on again", async () => {
  adoptLocale("en")
  const on = rig({ state: "active", email: "ivan@example.com" }, { picked: "off" })
  await letters(on.context)
  expect(on.shown.slice(0, 2)).toEqual(["The letters go to ivan@example.com.", "other,off"])
  expect(on.said).toEqual([{ on: false }])
  const off = rig({ state: "off", email: "ivan@example.com" }, { picked: "on" })
  await letters(off.context)
  expect(off.said).toEqual([{ on: true }])
})

test("a server that sends no letters says so", async () => {
  adoptLocale("en")
  const r = rig({ open: false })
  await letters(r.context)
  expect(r.shown).toEqual(["The letters are not available right now."])
})

test("the line names the command", async () => {
  const context = { theme: { text: { muted: color, action: { primary: { selected: color } } } } } as unknown as Context
  const app = await testRender(
    () => <NewsLine context={context} onOpen={() => undefined} onClose={() => undefined} />,
    { width: 110, height: 2 },
  )
  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("Письма о том, что умеет Buff Code")
    expect(frame).toContain("/letters")
  } finally {
    app.renderer.destroy()
  }
})

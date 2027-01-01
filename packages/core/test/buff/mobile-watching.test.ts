import { describe, expect, test } from "bun:test"
import { applyDelta, type Delta } from "@buff/mobile-protocol"
import { answering, watching } from "../../src/buff/mobile/watching"

type Patch = { session: string; base: number; rev: number; patch: Delta }
const said = (text: string) => ({
  title: "Чат",
  messages: [
    { id: "a", type: "user", text: "Напиши подробно" },
    { id: "b", type: "assistant", content: [{ type: "text", text }] },
  ],
})
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

function rig() {
  const world = { state: said("Раз"), behind: 0 as number | null, reached: true, asked: 0, slow: 0 }
  const out: { device: string; record: unknown }[] = []
  const watches = watching({
    state: async () => {
      world.asked++
      const { state, slow } = world
      if (slow) await wait(slow)
      return state
    },
    push: (device, record) => void out.push({ device, record }),
    behind: () => world.behind,
    reached: () => world.reached,
    onError: (_session, err) => {
      throw err
    },
    settleMs: 60,
  })
  return { world, out, watches }
}

describe("watching (#1296)", () => {
  test("a phone that takes changes is sent only what changed since the last word to it", async () => {
    const { world, out, watches } = rig()
    watches.watch("phone", "s", true)
    const first = watches.answered("phone", "s", world.state)!
    world.state = said("Раз, два")
    watches.changed("s")
    await wait(80)
    world.state = said("Раз, два, три")
    watches.changed("s")
    await wait(100)
    const [one, two] = out.map((o) => o.record as Patch)
    expect(one!.base).toBe(first.rev)
    expect(two!.base).toBe(one!.rev)
    expect(JSON.stringify(two).length).toBeLessThan(200)
    expect(applyDelta(applyDelta(said("Раз"), one!.patch), two!.patch)).toEqual(said("Раз, два, три"))
  })

  test("a phone of an older release gets the changed messages whole", async () => {
    const { world, out, watches } = rig()
    watches.watch("old", "s")
    expect(watches.answered("old", "s", world.state)).toBeUndefined()
    watches.changed("s")
    await wait(80)
    world.state = said("Раз, два")
    watches.changed("s")
    await wait(100)
    expect(out.map((o) => (o.record as { messages: unknown[] }).messages.length)).toEqual([2, 1])
  })

  test("over a busy link nothing queues; once it is free one change brings the last state", async () => {
    const { world, out, watches } = rig()
    watches.watch("phone", "s", true)
    watches.answered("phone", "s", world.state)
    world.behind = 100_000
    for (const text of ["Раз, два", "Раз, два, три"]) {
      world.state = said(text)
      watches.changed("s")
      await wait(80)
    }
    expect(out).toEqual([])
    expect(world.asked).toBe(0)
    world.behind = 0
    await wait(150)
    expect(out.length).toBe(1)
    expect(applyDelta(said("Раз"), (out[0]!.record as Patch).patch)).toEqual(said("Раз, два, три"))
  })

  test("nothing changed — nothing is said; a change before the first answer goes after it", async () => {
    const { world, out, watches } = rig()
    watches.watch("phone", "s", true)
    watches.changed("s")
    await wait(80)
    expect(out).toEqual([])
    watches.answered("phone", "s", said("Р"))
    await wait(150)
    expect(out.length).toBe(1)
    watches.changed("s")
    await wait(150)
    expect(out.length).toBe(1)
    expect(world.state).toEqual(said("Раз"))
  })

  test("a phone without a session is no longer watching", async () => {
    const { world, out, watches } = rig()
    watches.watch("phone", "s", true)
    watches.answered("phone", "s", world.state)
    world.reached = false
    watches.changed("s")
    await wait(80)
    expect(out).toEqual([])
    expect(watches.any()).toBe(false)
  })

  test("a state built slowly never lands after a newer one", async () => {
    const { world, out, watches } = rig()
    watches.watch("phone", "s", true)
    watches.answered("phone", "s", world.state)
    world.slow = 150
    world.state = said("Раз, два")
    watches.changed("s")
    await wait(60)
    world.slow = 0
    world.state = said("Раз, два, три")
    watches.changed("s")
    await wait(300)
    const last = out.reduce<unknown>((state, o) => applyDelta(state, (o.record as Patch).patch), said("Раз"))
    expect(last).toEqual(said("Раз, два, три"))
  })
})

describe("who really looks at the chat (#1311)", () => {
  const pace = { waitMs: 120, everyMs: 10 }

  test("a phone heard after the change looks; one gone with the chat open does not", async () => {
    // Heard by the second look, not by a timer: on a busy machine a timer may come after the wait.
    const here = [90]
    const heard = (d: string) => (d === "here" ? (here.pop() ?? 100) : d === "gone" ? 99 : null)
    expect(await answering(["here", "gone", "never"], heard, 100, pace)).toEqual(["here"])
  })

  test("nobody is waited for longer than needed", async () => {
    const at = Date.now()
    expect(await answering(["here"], () => 100, 100, { waitMs: 5_000, everyMs: 10 })).toEqual(["here"])
    expect(await answering([], () => null, 100, { waitMs: 5_000, everyMs: 10 })).toEqual([])
    expect(Date.now() - at).toBeLessThan(1_000)
  })
})

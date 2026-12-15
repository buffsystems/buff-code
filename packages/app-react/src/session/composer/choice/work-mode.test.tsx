import { afterEach, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { act } from "react"
import { settle } from "../../../test/render"
import type { ModelSelectionHandle } from "../models/use-selection"
import { useSession } from "../../context"
import { renderSessionSlot } from "../../test"
import { useWorkChoice, workOf, type WorkChoice } from "./work-mode"

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

/** The composer's selection: an agent of the list, and the agents picked through the choice. */
function selection(agent: string, names: string[]) {
  const picked: string[] = []
  const agents = names.map((name) => ({ name, mode: "primary" }))
  const handle = {
    selection: { agent: agents.find((item) => item.name === agent), agents },
    setAgent: (name: string) => picked.push(name),
  } as unknown as ModelSelectionHandle
  return { handle, picked }
}

async function mount(agent: string, names: string[]) {
  const pick = selection(agent, names)
  const seen: { choice?: WorkChoice } = {}
  function Probe() {
    const { server, sessionID } = useSession()
    seen.choice = useWorkChoice({ selection: pick.handle, server, sessionID })
    return null
  }
  const view = renderSessionSlot(<Probe />)
  cleanup.push(view.unmount)
  await settle()
  const choice = () => seen.choice as WorkChoice
  return { choice, picked: pick.picked }
}

// #894, #1074: the work mode is one choice — Work, Plan, Self-setup — offered as the engine's agents
// allow, the one in force named; every mode is one pick away from any other.
test("the modes the agents offer, and the one in force", () => {
  expect(workOf("build", [{ name: "build" }, { name: "plan" }, { name: "setup" }])).toEqual({
    work: "work",
    works: ["work", "plan", "setup"],
  })
  expect(workOf("plan", [{ name: "build" }, { name: "plan" }])).toEqual({ work: "plan", works: ["work", "plan"] })
  expect(workOf("review", [{ name: "review" }])).toEqual({ work: "work", works: ["work"] })
})

test("from Work, Self-setup turns on the setup agent and Plan the plan agent", async () => {
  const { choice, picked } = await mount("build", ["build", "plan", "setup"])
  act(() => choice().onWork("setup"))
  act(() => choice().onWork("plan"))
  expect(picked).toEqual(["setup", "plan"])
})

test("in Self-setup the choice says so; Work leads back to the working agent, Plan to Plan", async () => {
  const { choice, picked } = await mount("setup", ["setup", "plan", "build"])
  expect(choice().work).toBe("setup")
  act(() => choice().onWork("work"))
  act(() => choice().onWork("plan"))
  expect(picked).toEqual(["build", "plan"])
})

test("leaving Plan for Work never lands in Self-setup; the mode in force is not picked again", async () => {
  const { choice, picked } = await mount("plan", ["setup", "plan", "build"])
  act(() => choice().onWork("plan"))
  act(() => choice().onWork("work"))
  expect(picked).toEqual(["build"])
})

test("a custom working agent reads as Work", async () => {
  const { choice, picked } = await mount("review", ["review", "plan", "setup"])
  expect(choice().work).toBe("work")
  act(() => choice().onWork("setup"))
  expect(picked[0]).toBe("setup")
})

test("without the setup or the plan agent its mode is not offered", async () => {
  expect((await mount("build", ["build", "plan"])).choice().works).toEqual(["work", "plan"])
  expect((await mount("build", ["build"])).choice().works).toEqual(["work"])
})

// #1145: a mode switch in a long chat reads the whole chat again; the window warns first.
async function mountLong(contextTokens: number) {
  const pick = selection("build", ["build", "plan"])
  const seen: { choice?: WorkChoice; newChats: number } = { newChats: 0 }
  function Probe() {
    const { server, sessionID } = useSession()
    seen.choice = useWorkChoice({ selection: pick.handle, server, sessionID, newChat: () => seen.newChats++ })
    return null
  }
  const view = renderSessionSlot(<Probe />, { routes: { "config.get": () => [] } })
  cleanup.push(view.unmount)
  const answer = {
    id: "msg_a",
    type: "assistant",
    time: { created: 1, completed: 2 },
    tokens: { input: 1000, output: 500, reasoning: 0, cache: { read: contextTokens - 1500, write: 0 } },
  } as unknown as SessionMessageInfo
  act(() =>
    view.server.data.state.set((state) => ({
      ...state,
      session: { ...state.session, message: { ...state.session.message, ses_test: [answer] } },
    })),
  )
  await settle()
  const button = (label: string) =>
    [...document.body.querySelectorAll("button")].find((item) => item.textContent === label) as HTMLButtonElement
  return { choice: () => seen.choice as WorkChoice, picked: pick.picked, seen, button }
}

test("in a long chat the switch waits for the person: switch anyway, or a new chat instead", async () => {
  const view = await mountLong(150_000)
  act(() => view.choice().onWork("plan"))
  await settle()
  expect(view.picked).toEqual([])
  expect(document.body.textContent).toContain("Switching the mode in the middle of a long conversation")
  act(() => view.button("Switch anyway").click())
  expect(view.picked).toEqual(["plan"])

  act(() => view.choice().onWork("plan"))
  await settle()
  act(() => view.button("Start a new chat").click())
  expect(view.seen.newChats).toBe(1)
  expect(view.picked).toEqual(["plan"])
})

test("in a short chat the mode switches at once", async () => {
  const view = await mountLong(20_000)
  act(() => view.choice().onWork("plan"))
  expect(view.picked).toEqual(["plan"])
})

// #1237: the offer to hand chats over shows by itself only while no chat is at work, each answer
// means what its button says, and an answer given on another device closes it here.
import { expect, test } from "bun:test"
import type { BuffImprove } from "@opencode/schema/buff-improve"
import { act } from "react"
import type { DataState } from "../../core/data/state"
import { DialogProvider } from "../../dialog/dialogs"
import { english } from "../../i18n/i18n"
import { I18nProvider } from "../../i18n/provider"
import { fakeServer } from "../../session/test"
import { render } from "../../test/render"
import { memoryStorage } from "../../test/storage"
import { onboardingPending } from "../onboarding/state"
import { ImproveOnQuiet } from "./offer"

const chat = (id: string, project: string | null = "shop"): BuffImprove.Chat => ({
  id,
  title: `Chat ${id}`,
  project,
  updated: 1_700_000_000_000,
  changed: false,
})
const wait = (ms = 20) => act(() => new Promise<void>((done) => setTimeout(done, ms)))
const press = async (label: string) => {
  const button = [...document.querySelectorAll("button")].find((one) => one.textContent === label)
  if (!button) throw new Error(`no button «${label}»: ${document.body.textContent}`)
  act(() => button.click())
  await wait()
}
const says = (text: string) => document.body.textContent?.includes(text) ?? false
const OFFER = "Will you help improve our model?"

onboardingPending.set(() => false)
let servers = 0
async function mount(busy = false) {
  const status = { available: true, offer: true, off: false, signedIn: false, every: 50 }
  const said: unknown[] = []
  let changed: () => void = () => undefined
  const rpc = {
    status: async () => ({ ...status }),
    chats: async () => [chat("a"), chat("b"), chat("c", null)],
    answer: async (input: { answer: string }) => (said.push(input.answer), (status.offer = false), {}),
    send: async (input: { chats: string[] }) => (said.push(input.chats), (status.offer = false), {}),
    events: { on: (_: string, listener: () => void) => ((changed = listener), () => undefined) },
  }
  const fake = fakeServer()
  const server = { ...fake.server, key: `improve-${servers++}`, api: () => ({ rpc: () => rpc }) } as never
  const active = (on: boolean) => {
    const active: DataState["session"]["active"] = on ? { ses_1: "running" } : {}
    act(() => fake.server.data.state.set((state) => ({ ...state, session: { ...state.session, active } })))
  }
  if (busy) active(true)
  const view = render(
    <I18nProvider storage={memoryStorage()} initial={{ locale: "en", dictionary: english }}>
      <DialogProvider>
        <ImproveOnQuiet server={server} quietMs={5} />
      </DialogProvider>
    </I18nProvider>,
  )
  await wait()
  return { ...view, said, status, active, changed: () => changed() }
}

test("«Share» opens the past chats, all ticked, and sends what is left ticked", async () => {
  const view = await mount()
  expect(says(OFFER)).toBe(true)
  await press("Share")
  expect(says("Which chats to send")).toBe(true)
  const row = [...document.querySelectorAll("label")].find((one) => one.textContent?.includes("Chat b"))
  act(() => row?.querySelector("input")?.click())
  await press("Send 2 chats")
  expect(view.said).toEqual([["a", "c"]])
  view.unmount()
})

test("«I won’t share» is a refusal and gets a thank-you", async () => {
  const view = await mount()
  await press("I won’t share")
  expect(view.said).toEqual(["no"])
  expect(says("Thank you for using Buff")).toBe(true)
  await press("Continue")
  expect(says("Thank you for using Buff")).toBe(false)
  view.unmount()
})

test("«Ask me later», and «Share» with nothing sent, both wait for new chats", async () => {
  const later = await mount()
  await press("Ask me later")
  expect(later.said).toEqual(["later"])
  later.unmount()
  const share = await mount()
  await press("Share")
  await press("Cancel")
  expect(share.said).toEqual(["later"])
  share.unmount()
})

test("while a chat is at work nothing shows; it does once the work is over", async () => {
  const view = await mount(true)
  expect(says(OFFER)).toBe(false)
  view.active(false)
  await wait()
  expect(says(OFFER)).toBe(true)
  await press("Ask me later")
  view.unmount()
})

test("answered on another device, the offer closes without an answer from here", async () => {
  const view = await mount()
  expect(says(OFFER)).toBe(true)
  view.status.offer = false
  act(view.changed)
  await wait()
  expect(says(OFFER)).toBe(false)
  expect(view.said).toEqual([])
  view.unmount()
})

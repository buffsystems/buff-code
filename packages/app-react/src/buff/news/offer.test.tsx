// #978: the letters card says what is agreed to, keeps the result on screen after subscribing, and
// closed, it tells the machine; a wrong address is said in place.
import { expect, test } from "bun:test"
import { act } from "react"
import { english } from "../../i18n/i18n"
import { I18nProvider } from "../../i18n/provider"
import { PlatformProvider } from "../../platform/context"
import { fakeServer } from "../../session/test"
import { render } from "../../test/render"
import { memoryStorage } from "../../test/storage"
import { NewsCard } from "./offer"

const wait = (ms = 20) => act(() => new Promise<void>((done) => setTimeout(done, ms)))
const says = (text: string) => document.body.textContent?.includes(text) ?? false
const button = (action: string) => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!

async function mount(input: { show?: boolean; suggest?: string | null; result?: string } = {}) {
  const said: unknown[] = []
  const opened: string[] = []
  const state = { show: input.show ?? true, result: input.result ?? "sent" }
  let changed: () => void = () => undefined
  const rpc = {
    offer: async () => ({ show: state.show, suggest: input.suggest ?? null, policy: "https://x.test/legal/privacy" }),
    ask: async (asked: unknown) => {
      said.push(asked)
      if (state.result === "sent") state.show = false
      changed()
      return { result: state.result }
    },
    close: async () => (said.push("close"), {}),
    events: { on: (_: string, listener: () => void) => ((changed = listener), () => undefined) },
  }
  const server = { ...fakeServer().server, key: "news", api: () => ({ rpc: () => rpc }) } as never
  const view = render(
    <PlatformProvider value={{ openExternal: (url: string) => void opened.push(url) } as never}>
      <I18nProvider storage={memoryStorage()} initial={{ locale: "en", dictionary: english }}>
        <NewsCard server={server} />
      </I18nProvider>
    </PlatformProvider>,
  )
  await wait()
  return { view, said, opened, state }
}

test("the account's address is filled in; subscribing leaves what to do next on screen", async () => {
  const { view, said, opened } = await mount({ suggest: "ivan@example.com" })
  expect(says("By subscribing you agree to receive these letters.")).toBe(true)
  act(() => document.querySelector<HTMLButtonElement>(".buff-news__link")!.click())
  expect(opened).toEqual(["https://x.test/legal/privacy"])
  act(() => button("news-subscribe").click())
  await wait()
  expect(said).toEqual([{ email: "ivan@example.com", source: "window" }])
  expect(says("We sent a letter to ivan@example.com.")).toBe(true)
  act(() => button("news-close").click())
  await wait()
  expect(document.querySelector('[data-component="buff-news-offer"]')).toBeNull()
  expect(said.at(-1)).toBe("close")
  view.unmount()
})

test("a wrong address is said under the field", async () => {
  const { view } = await mount({ suggest: "ivan@example", result: "bad" })
  act(() => button("news-subscribe").click())
  await wait()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("does not look like an email")
  view.unmount()
})

test("nothing is shown when the machine has nothing to offer", async () => {
  const { view } = await mount({ show: false })
  expect(document.querySelector('[data-component="buff-news-offer"]')).toBeNull()
  view.unmount()
})

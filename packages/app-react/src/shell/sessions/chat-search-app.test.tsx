// #1038: the chat search opened the way the window opens it — inside the real App, through the
// window's own dialog host. That host stands outside the tabs, the commands and the shell's
// settings: a dialog that reads any of them there takes the whole window down («useTabs must be
// used inside TabsProvider» in v0.30.0). Every entry point, both layouts, both tab layouts.
import { afterEach, expect, test } from "bun:test"
import { act } from "react"
import { App } from "../../app"
import { english } from "../../i18n/i18n"
import { DEFAULT_STORAGE, type Platform } from "../../platform/platform"
import { createCore, type Core } from "../../react/core"
import { createMemoryHistory } from "../../router/history"
import { render, settle } from "../../test/render"
import { memoryStorage } from "../../test/storage"

type Appearance = { layout: "simple" | "developer"; tabLayout: "vertical" | "horizontal" }

const mounted: { core?: Core; unmount?: () => void } = {}
afterEach(() => {
  mounted.unmount?.()
  mounted.core?.dispose()
})

/** The window over a service that answers nothing: a fresh profile, as in the report. */
async function mount(appearance: Appearance, url = "/") {
  const spaces = new Map<string, ReturnType<typeof memoryStorage>>()
  const storage = (name: string) => {
    const known = spaces.get(name) ?? memoryStorage()
    spaces.set(name, known)
    return known
  }
  storage(DEFAULT_STORAGE).setItem("settings.v3", JSON.stringify({ appearance }))
  const platform = {
    platform: "web",
    openExternal: () => undefined,
    restart: async () => undefined,
    notify: async () => undefined,
    storage,
    fetch: (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch,
  } as Platform
  const core = createCore({
    platform,
    servers: [{ type: "http", http: { url: "http://127.0.0.1:1" } }],
    defaultServer: "http://127.0.0.1:1",
  })
  mounted.core = core
  const view = render(
    <App core={core} history={createMemoryHistory(url)} language={{ locale: "en", dictionary: english }} />,
  )
  mounted.unmount = view.unmount
  await settle()
  return view
}

const crashed = () => document.querySelector('[data-component="error-page"]')
const field = () => document.querySelector<HTMLInputElement>(".ui-search__input")
const key = (target: EventTarget | null, init: KeyboardEventInit) =>
  act(() => void target?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })))

const LAYOUTS: Appearance[] = [
  { layout: "developer", tabLayout: "vertical" },
  { layout: "developer", tabLayout: "horizontal" },
  { layout: "simple", tabLayout: "vertical" },
  { layout: "simple", tabLayout: "horizontal" },
]

for (const appearance of LAYOUTS) {
  const name = `${appearance.layout}, ${appearance.tabLayout} tabs`

  test(`Ctrl+K opens the search in the window (${name}); Enter on «New chat» and Esc leave it standing`, async () => {
    await mount(appearance)
    expect(crashed()).toBeNull()
    key(document, { key: "k", ctrlKey: true })
    await settle()
    expect(crashed()).toBeNull()
    expect(field()).not.toBeNull()
    expect(document.querySelector('.ui-search [role="option"][aria-selected="true"]')?.textContent).toContain("New")
    key(field(), { key: "Escape" })
    await settle()
    expect(field()).toBeNull()
    key(document, { key: "k", ctrlKey: true })
    await settle()
    key(field(), { key: "Enter" })
    await settle()
    expect(field()).toBeNull()
    expect(crashed()).toBeNull()
  })

  // #1066: the search is a row of the sidebar's one menu.
  test(`«Поиск» of the sidebar's menu opens the search (${name})`, async () => {
    const view = await mount(appearance)
    const button = view.element.querySelector<HTMLButtonElement>('[data-action="buff-search-open"]')
    // With the tabs in the titlebar there is no sidebar: the shortcut is the way in.
    if (appearance.tabLayout === "horizontal") return expect(button).toBeNull()
    expect(button).not.toBeNull()
    act(() => button?.click())
    await settle()
    expect(crashed()).toBeNull()
    expect(field()).not.toBeNull()
  })
}

test("on the Projects page and on a new chat the search opens as well", async () => {
  for (const url of ["/projects", "/automations"]) {
    await mount({ layout: "developer", tabLayout: "vertical" }, url)
    key(document, { key: "k", ctrlKey: true })
    await settle()
    expect(crashed()).toBeNull()
    expect(field()).not.toBeNull()
    mounted.unmount?.()
    mounted.core?.dispose()
    mounted.unmount = undefined
    mounted.core = undefined
  }
})

// #1066: one sidebar for the web, the window and the phone — its menu in the shared order, the view
// of the chats as a switch, no «Главная» and no self-setup section.
test("the sidebar lists the one menu in its order, with the chats' view switch under it", async () => {
  const view = await mount({ layout: "developer", tabLayout: "vertical" })
  const side = view.element.querySelector('[data-slot="vertical-tabs-sidebar"]')!
  expect([...side.querySelectorAll<HTMLElement>("nav [data-action]")].map((row) => row.dataset.action)).toEqual([
    "buff-search-open",
    "buff-automations-open",
    "buff-workflows-open",
    "buff-phone-open",
    "buff-settings-open",
    "vertical-tabs-new-session",
  ])
  expect(side.querySelector('[data-action="buff-brand-new-chat"]')).not.toBeNull()
  expect(side.querySelector('[data-action="buff-sidebar-fold"]')).not.toBeNull()
  expect(side.querySelector('[data-action="vertical-tabs-home"]')).toBeNull()
  expect(side.querySelector('[data-component="buff-sessions-setup"]')).toBeNull()
  const pressed = () =>
    [...side.querySelectorAll<HTMLElement>(".ui-segmented__item")].map((item) => item.getAttribute("aria-pressed"))
  expect(pressed()).toEqual(["true", "false"])
  act(() => side.querySelectorAll<HTMLElement>(".ui-segmented__item")[1]?.click())
  await settle()
  expect(pressed()).toEqual(["false", "true"])
  expect(crashed()).toBeNull()
})

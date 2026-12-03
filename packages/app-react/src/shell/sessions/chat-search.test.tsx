// #1032: the window's chat search as a person meets it — the field-shaped button and Ctrl/Cmd+K
// open the dialog; recent chats before typing; groups for a query; Enter opens, Esc closes.
import { expect, test } from "bun:test"
import { act } from "react"
import type { SearchRow } from "@buff/ui/react"
import { CommandProvider } from "../../commands/provider"
import { DialogProvider, useDialog } from "../../dialog/dialogs"
import { english } from "../../i18n/i18n"
import { I18nProvider } from "../../i18n/provider"
import { render, settle } from "../../test/render"
import { ChatSearchView, useChatSearchShortcut } from "./chat-search"

const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const NOW = Date.now()
const chats = [
  { id: "ses_menu", title: "Autumn menu", updated: NOW - 1000, projectId: "/work/cafe", project: "Cafe" },
  { id: "ses_trip", title: "Three-day route", updated: NOW - 5000, projectId: null },
]
const projects = [{ id: "/work/cafe", name: "Cafe" }]
const hit = {
  chat: "ses_trip",
  message: "msg_1",
  title: "Three-day route",
  projectId: null,
  role: "assistant" as const,
  time: NOW,
  before: "a dinner with a tasting ",
  match: "menu",
  after: " in the old town",
  more: 1,
}

function mount() {
  const picked: SearchRow[] = []
  const asked: string[] = []
  function Screen() {
    const dialog = useDialog()
    const open = () =>
      void dialog.show((close) => (
        <ChatSearchView
          chats={chats}
          projects={projects}
          ask={async (query) => (asked.push(query), { hits: query === "menu" ? [hit] : [], next: null })}
          onPick={(row) => picked.push(row)}
          onClose={close}
        />
      ))
    useChatSearchShortcut(open)
    // The way in beside the shortcut: the sidebar's «Поиск» row runs the same opener (#1066).
    return (
      <button type="button" className="ui-search-button" onClick={open}>
        Search
      </button>
    )
  }
  const view = render(
    <I18nProvider storage={storage} initial={{ locale: "en", dictionary: english }}>
      <DialogProvider>
        <CommandProvider>
          <Screen />
        </CommandProvider>
      </DialogProvider>
    </I18nProvider>,
  )
  return { view, picked, asked }
}

const field = () => document.querySelector<HTMLInputElement>(".ui-search__input")
const groups = () => [...document.querySelectorAll(".ui-search__heading")].map((item) => item.textContent)
const options = () => [...document.querySelectorAll('.ui-search [role="option"]')]
const key = (target: EventTarget | null, init: KeyboardEventInit) =>
  act(() => void target?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })))
const type = (text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), text)
    field()?.dispatchEvent(new Event("input", { bubbles: true }))
  })
/** The pause before the machine is asked, and its answer. */
const answered = async () => {
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 320))))
  await settle()
}

test("a press on the way in opens the search: a new chat, then the recent chats and the projects", async () => {
  const { view } = mount()
  const button = view.element.querySelector<HTMLButtonElement>(".ui-search-button")
  expect(button?.textContent).toContain("Search")
  expect(field()).toBeNull()
  act(() => button?.click())
  await settle()
  expect(field()).not.toBeNull()
  expect(groups()).toEqual(["Recent chats", "Projects"])
  expect(options().map((item) => item.querySelector(".ui-search__title")?.textContent)).toEqual([
    "New chat",
    "Autumn menu",
    "Three-day route",
    "Cafe",
  ])
  expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain("New chat")
  view.unmount()
})

test("Ctrl+K opens it; a query lists chats, projects and matches inside messages; Enter opens the chat", async () => {
  const { view, picked, asked } = mount()
  key(document, { key: "k", ctrlKey: true })
  await settle()
  expect(field()).not.toBeNull()
  type("menu")
  // Titles answer at once; the machine is asked after a pause.
  expect(options().map((item) => item.querySelector(".ui-search__title")?.textContent)).toEqual(["Autumn menu"])
  expect(asked).toEqual([])
  await answered()
  expect(asked).toEqual(["menu"])
  expect(groups()).toEqual(["Chats", "In messages"])
  const found = document.querySelector(".ui-search__snippet")
  expect(found?.textContent).toBe("a dinner with a tasting menu in the old town")
  expect(found?.querySelector("mark")?.textContent).toBe("menu")
  key(field(), { key: "Enter" })
  await settle()
  expect(picked.map((row) => [row.kind, row.id])).toEqual([["chat", "ses_menu"]])
  expect(field()).toBeNull()
  view.unmount()
})

test("the arrows reach a match inside a message; Esc closes without a choice", async () => {
  const { view, picked } = mount()
  key(document, { key: "k", ctrlKey: true })
  await settle()
  type("menu")
  await answered()
  key(field(), { key: "ArrowDown" })
  key(field(), { key: "Enter" })
  await settle()
  expect(picked.map((row) => (row.kind === "message" ? [row.chat, row.id] : row.kind))).toEqual([["ses_trip", "msg_1"]])
  key(document, { key: "k", ctrlKey: true })
  await settle()
  expect(field()).not.toBeNull()
  key(field(), { key: "Escape" })
  await settle()
  expect(field()).toBeNull()
  expect(picked).toHaveLength(1)
  view.unmount()
})

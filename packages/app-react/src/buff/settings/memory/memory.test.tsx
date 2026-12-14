// /memory in the window (#1137, spec §6.12): the files with both indexes, the memory folder, the size
// warnings and the decision on outside files — rendered from a controller's state, in both languages.
import { afterEach, expect, test } from "bun:test"
import { act } from "react"
import { DialogProvider } from "../../../dialog/dialogs"
import { english } from "../../../i18n/i18n"
import { I18nProvider } from "../../../i18n/provider"
import { render, settle } from "../../../test/render"
import { memoryStorage } from "../../../test/storage"
import type { MemoryController, MemoryState } from "./controller"
import { MemoryFiles } from "./files"
import { ImportsDialog, MemoryImports } from "./imports"
import { MemoryFolder, MemoryWarnings } from "./section"

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

const INDEX = "/data/memory/shop-1/MEMORY.md"
const state: MemoryState = {
  list: {
    enabled: true,
    files: [
      { path: "/home/me/.config/buff/AGENTS.md", scope: "user", exists: true, modified: 1, enabled: true },
      { path: "/home/me/.config/buff/memory/MEMORY.md", scope: "user", exists: false, enabled: true, notes: true },
      { path: "/p/AGENTS.md", scope: "project", exists: false, enabled: true },
      { path: "/p/.buff/rules/web.md", scope: "project", exists: true, enabled: false, kind: "rule", paths: ["web/**"] },
      { path: INDEX, scope: "project", exists: true, modified: 1, enabled: true, notes: true },
    ],
    notes: {
      account: { path: "/home/me/.config/buff/memory/MEMORY.md", enabled: true },
      project: { path: INDEX, enabled: true },
    },
    warnings: [
      { kind: "too-large", path: "/p/AGENTS.md", bytes: 9, limit: 5 },
      { kind: "outside-link", path: "/p/.buff/rules/out.md", target: "/etc/x" },
    ],
  },
  imports: { state: "pending", paths: ["/home/me/notes.md"] },
}

function show(locale: "ru" | "en", calls: unknown[][] = []) {
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args])
      return Promise.resolve(name === "read" ? { text: "" } : undefined)
    }
  const controller = {
    state,
    enabled: true,
    files: state.list.files,
    read: record("read"),
    write: record("write"),
    enable: record("enable"),
    decide: record("decide"),
  } as unknown as MemoryController
  const view = render(
    <I18nProvider storage={memoryStorage()} initial={{ locale, dictionary: english }}>
      <DialogProvider>
        <MemoryFolder controller={controller} project />
        <MemoryWarnings controller={controller} />
        <MemoryImports controller={controller} />
        <MemoryFiles controller={controller} scopes={["project", "user"]} />
      </DialogProvider>
    </I18nProvider>,
  )
  cleanup.push(view.unmount)
  return view
}
const rows = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[data-component="buff-memory-row"]')]

test("the files of both scopes are listed with both memory indexes; a missing one offers to create it", async () => {
  const view = show("en")
  await settle()
  expect(rows(view.element).map((row) => row.querySelector(".buff-settings-name")!.textContent)).toEqual([
    "/p/AGENTS.md",
    "/p/.buff/rules/web.md",
    INDEX,
    "/home/me/.config/buff/AGENTS.md",
    "/home/me/.config/buff/memory/MEMORY.md",
  ])
  const index = rows(view.element)[2]!
  expect(index.dataset.kind).toBe("index")
  expect(index.textContent).toContain("memory index — the model saves memories next to it")
  expect(rows(view.element)[1]!.textContent).toContain("rule for web/**")
  const missing = rows(view.element)[0]!
  expect(missing.textContent).toContain("There is no file yet — opening it creates it.")
  expect(missing.querySelector('[data-action="buff-memory-edit"]')!.textContent).toBe("Create")
  // No switch for a file that is not there; the rule's switch is named by its path.
  expect(missing.querySelector('[role="switch"]')).toBeNull()
  expect(rows(view.element)[1]!.querySelector('[role="switch"]')!.getAttribute("aria-label")).toBe(
    "/p/.buff/rules/web.md",
  )
})

test("selecting a file that does not exist yet creates it, then opens it", async () => {
  const calls: unknown[][] = []
  const view = show("en", calls)
  await settle()
  await act(async () => rows(view.element)[0]!.querySelector<HTMLElement>('[data-action="buff-memory-edit"]')!.click())
  await settle()
  expect(calls.map((call) => call[0])).toEqual(["write", "read"])
  expect(calls[0]).toEqual(["write", state.list.files[2], ""])
  expect(document.querySelector('[data-component="buff-memory-form"], form[name="buff-memory-form"]')).not.toBeNull()
})

test("the memory folder is the project's; size warnings are listed in words, nothing else", async () => {
  const view = show("ru")
  await settle()
  const folder = view.element.querySelector<HTMLElement>('[data-action="buff-memory-folder"]')!
  expect(folder.title).toBe("/data/memory/shop-1")
  expect(folder.textContent).toBe("Открыть папку памяти")
  const warnings = view.element.querySelector('[data-component="buff-memory-warnings"]')!
  expect(warnings.getAttribute("role")).toBe("status")
  expect(warnings.textContent).toContain("/p/AGENTS.md больше предела и не загружен")
  expect(warnings.textContent).not.toContain("out.md")
})

test("files from outside the project wait for a decision that /memory can change", async () => {
  const calls: unknown[][] = []
  const view = show("en", calls)
  await settle()
  const imports = view.element.querySelector<HTMLElement>('[data-component="buff-memory-imports"]')!
  expect(imports.dataset.state).toBe("pending")
  expect(imports.textContent).toContain("/home/me/notes.md")
  expect(imports.textContent).toContain("Waiting for your decision — the model does not read them yet.")
  act(() => imports.querySelector<HTMLElement>('[data-action="buff-memory-imports-allow"]')!.click())
  expect(calls).toContainEqual(["decide", "approved"])
})

test("the dialog on opening such a project lists the files and asks allow or not", async () => {
  const choices: unknown[] = []
  const view = render(
    <I18nProvider storage={memoryStorage()} initial={{ locale: "ru", dictionary: english }}>
      <ImportsDialog paths={["/home/me/notes.md"]} onChoice={(choice) => choices.push(choice)} />
    </I18nProvider>,
  )
  cleanup.push(view.unmount)
  await settle()
  const dialog = document.querySelector<HTMLElement>('[data-component="buff-memory-imports-dialog"]')!
  expect(dialog.textContent).toContain("/home/me/notes.md")
  const decline = document.querySelector<HTMLElement>('[data-action="buff-memory-imports-decline"]')!
  expect(decline.textContent).toBe("Не разрешать")
  act(() => decline.click())
  expect(choices).toEqual(["declined"])
})

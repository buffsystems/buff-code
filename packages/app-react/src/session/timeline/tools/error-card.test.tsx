// #1044: a failed step opens like a successful one — the call as it was made and the error whole —
// also when the error has no «summary: detail» shape (the chevron turned, nothing opened).
import { afterEach, expect, test } from "bun:test"
import { act } from "react"
import { english } from "../../../i18n/i18n"
import { I18nProvider } from "../../../i18n/provider"
import { render } from "../../../test/render"
import { ToolErrorCard } from "./common"
import { toolErrorCall } from "./info"

const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

const ERROR = "Invalid browser URL. Use an HTTP/HTTPS URL or about:blank without embedded credentials."
const CODE = 'const r = await tools.browser.tabs.open({ url: "file:///Volumes/DATA/x.html" })'

function mount(error: string, call?: string) {
  const view = render(
    <I18nProvider storage={storage} initial={{ locale: "en", dictionary: english }}>
      <ToolErrorCard tool="execute" error={error} call={call} subtitle={CODE} />
    </I18nProvider>,
  )
  cleanup.push(view.unmount)
  const open = () =>
    act(() => view.element.querySelector<HTMLButtonElement>('[data-slot="collapsible-trigger"]')!.click())
  const content = () => view.element.querySelector('[data-slot="collapsible-content"]')
  return { open, content }
}

test("an error without a «summary: detail» shape opens to the whole error and the call", () => {
  const card = mount(ERROR, CODE)
  expect(card.content()).toBeNull()
  card.open()
  expect(card.content()?.textContent).toContain(ERROR)
  expect(card.content()?.querySelector('[data-slot="bash-command"]')?.textContent).toBe(CODE)
})

test("a «summary: detail» error opens to the error whole, not only its tail", () => {
  const card = mount("Error: execute failed: page closed")
  card.open()
  expect(card.content()?.textContent).toContain("failed: page closed")
})

test("the call of a failed step: the command, the code, or the arguments as written", () => {
  const base = { metadata: {}, status: "error" as const }
  expect(toolErrorCall({ ...base, tool: "shell", input: { command: "ls -la" } })).toBe("ls -la")
  expect(toolErrorCall({ ...base, tool: "execute", input: { code: CODE } })).toBe(CODE)
  expect(toolErrorCall({ ...base, tool: "read", input: { path: "a.txt" } })).toBe('{\n  "path": "a.txt"\n}')
  expect(toolErrorCall({ ...base, tool: "read", input: {} })).toBeUndefined()
})

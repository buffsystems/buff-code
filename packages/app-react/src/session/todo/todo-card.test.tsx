// #1043: the window draws the agent's to-do list as the phone does — the design system's card,
// in the timeline of both layouts and in the strip over the box.
import { afterEach, expect, test } from "bun:test"
import { english } from "../../i18n/i18n"
import { I18nProvider } from "../../i18n/provider"
import { render } from "../../test/render"
import { TodoTool } from "../timeline/tools/simple-tools"
import { BuffTodoCard } from "./todo-card"

const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

const todos = [
  { content: "Collect the facts", status: "completed" as const },
  { content: "Draft the ADR", status: "in_progress" as const },
  { content: "Draw the diagrams", status: "pending" as const },
]

function mount(node: React.ReactNode) {
  const view = render(
    <I18nProvider storage={storage} initial={{ locale: "en", dictionary: english }}>
      {node}
    </I18nProvider>,
  )
  cleanup.push(view.unmount)
  return view.element
}

test("the timeline step is the design system's card: its line, open, the phone's marks", () => {
  const element = mount(<TodoTool tool="todo_update" input={{ todos }} metadata={{}} status="completed" />)
  const toggle = element.querySelector(".ui-todo .ui-todo__toggle")
  expect(toggle?.textContent).toBe("To-dos · 1 of 3 · Draft the ADR")
  expect(toggle?.getAttribute("aria-expanded")).toBe("true")
  expect(element.querySelector(".ui-todo__item--completed svg")?.getAttribute("class")).toContain("lucide-circle-check")
  expect(element.querySelectorAll(".ui-todo__item")).toHaveLength(3)
})

test("all done: the line says so; the strip over the box starts folded", () => {
  const done = todos.map((item) => ({ ...item, status: "completed" as const }))
  const element = mount(<BuffTodoCard items={done} defaultOpen={false} />)
  const toggle = element.querySelector(".ui-todo__toggle")
  expect(toggle?.textContent).toBe("To-dos · 3 of 3 · all done")
  expect(toggle?.getAttribute("aria-expanded")).toBe("false")
  expect(element.querySelector(".ui-todo__list")).toBeNull()
})

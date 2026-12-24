// Запрос разрешения (#1142): текст в поле — пояснение к отказу. Решает только кнопка: человек,
// набравший «Разрешаю» и нажавший Enter, получал отказ с этим текстом.
import { afterEach, expect, mock, test } from "bun:test"
import { act } from "react"
import type { PermissionRequest } from "@opencode/client/promise"
import { settle } from "../../test/render"
import { renderSessionSlot } from "../test"

// The diff view pulls in a module worker that `bun test` cannot load; this request has no diff.
mock.module("../timeline/tools/code-view", () => ({ DiffView: () => null }))
const { PermissionDock } = await import("./permission-dock")

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

const request = {
  id: "per_1",
  sessionID: "ses_1",
  action: "shell",
  resources: ["git status"],
  metadata: {},
  save: [],
} as unknown as PermissionRequest

function mount(over: Partial<PermissionRequest> = {}) {
  const decisions: [string, string | undefined][] = []
  const view = renderSessionSlot(
    <PermissionDock
      request={{ ...request, ...over }}
      responding={false}
      subagent={false}
      onDecide={(response, message) => decisions.push([response, message])}
    />,
  )
  cleanup.push(view.unmount)
  const field = view.element.querySelector<HTMLInputElement>('[data-action="buff-permission-feedback"]')!
  const type = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text)
      field.dispatchEvent(new Event("input", { bubbles: true }))
    })
  const button = (action: string) => view.element.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!
  return {
    decisions,
    field,
    type,
    button,
    lines: () =>
      [...view.element.querySelectorAll('[data-slot="permission-patterns"] code')].map((line) => line.textContent),
  }
}

test("Enter in the note field decides nothing", async () => {
  const dock = mount()
  await settle()
  dock.type("Разрешаю")
  act(() => {
    dock.field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  })
  expect(dock.decisions).toEqual([])
})

test("the deny button says it carries the note and sends it", async () => {
  const dock = mount()
  await settle()
  const plain = dock.button("buff-permission-deny").textContent
  dock.type("не трогай эту папку")
  expect(dock.button("buff-permission-deny").textContent).not.toBe(plain)
  act(() => dock.button("buff-permission-deny").click())
  expect(dock.decisions).toEqual([["reject", "не трогай эту папку"]])
})

test("allowing with text in the field allows", async () => {
  const dock = mount()
  await settle()
  dock.type("Разрешаю")
  act(() => dock.button("buff-permission-once").click())
  expect(dock.decisions).toEqual([["once", undefined]])
})

test("the rule for «any» is not shown as a line (#1256)", async () => {
  const dock = mount({ resources: ["git status", "*"] })
  await settle()
  expect(dock.lines()).toEqual(["git status"])
})

import { expect, test } from "bun:test"
import { createComposerDraft } from "../draft/draft"
import { memoryStorage } from "../../../test/storage"
import { createComposerController } from "./controller"

const text = (content: string) => [{ type: "text" as const, content, start: 0, end: content.length }]

test("a controller disconnected by an effect cleanup follows its draft again once reconnected", () => {
  const storage = memoryStorage()
  const draft = createComposerDraft({ host: { storage: () => storage }, target: { key: "prompt" } })
  const controller = createComposerController(draft, () => ({
    commands: () => [],
    context: () => [],
    searchContextFiles: () => [],
    attach: () => undefined,
    locale: () => "en",
    submit: { available: () => true, working: () => false, onSubmit: () => undefined, onStop: () => undefined },
  }))
  const editor = document.createElement("div")
  controller.mount(editor)
  // React's strict mode runs an effect's cleanup and the effect again on mount.
  const disconnect = controller.connect()
  disconnect()
  draft.set(text("restored while away"))
  controller.connect()
  expect(editor.textContent).toBe("restored while away")
  draft.set(text("and changed again"))
  expect(editor.textContent).toBe("and changed again")
})

// #1146: an attachment's mark is a tinted span in the box; deleting it takes the attachment away.
test("an attachment's mark shows as a span, and deleting it removes the attachment", () => {
  const storage = memoryStorage()
  const draft = createComposerDraft({ host: { storage: () => storage }, target: { key: "marks" } })
  const controller = createComposerController(draft, () => ({
    commands: () => [],
    context: () => [],
    searchContextFiles: () => [],
    attach: () => undefined,
    locale: () => "ru",
    submit: { available: () => true, working: () => false, onSubmit: () => undefined, onStop: () => undefined },
  }))
  const editor = document.createElement("div")
  controller.mount(editor)
  draft.set(text("глянь сюда"), 6)
  draft.attach({ type: "buff-text", id: "t1", kind: "paste", text: "a\nb\nc" }, "ru")
  expect(editor.textContent).toBe("глянь [Текст 1: 3 строки] сюда")
  const mark = editor.querySelector<HTMLElement>("[data-mark]")
  expect(mark?.textContent).toBe("[Текст 1: 3 строки]")
  expect(mark?.contentEditable).toBe("false")
  mark?.remove()
  editor.dispatchEvent(new Event("input"))
  expect(draft.current().some((part) => part.type === "buff-text")).toBe(false)
  expect(draft.current().map((part) => ("content" in part ? part.content : "")).join("")).toBe("глянь  сюда")
})

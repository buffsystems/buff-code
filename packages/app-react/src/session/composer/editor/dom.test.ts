import { expect, test } from "bun:test"
import { parseEditor, pressedMark, renderEditor } from "./dom"

test("mentions render as non-editable spans and parse back with their part", () => {
  const editor = document.createElement("div")
  renderEditor(editor, [
    { type: "text", content: "see ", start: 0, end: 4 },
    { type: "file", path: "src/a.ts", content: "@src/a.ts", start: 4, end: 13 },
    { type: "agent", name: "review", content: "@review", start: 13, end: 20 },
  ])
  const mention = editor.querySelector<HTMLElement>('[data-mention="file"]')
  expect(mention?.contentEditable).toBe("false")
  expect(parseEditor(editor)).toEqual([
    { type: "text", content: "see ", start: 0, end: 4 },
    { type: "file", path: "src/a.ts", content: "@src/a.ts", start: 4, end: 13 },
    { type: "agent", name: "review", content: "@review", start: 13, end: 20 },
  ])
})

test("line breaks and blank content read as one empty text part", () => {
  const editor = document.createElement("div")
  editor.innerHTML = "one<br>two"
  expect(parseEditor(editor)).toEqual([{ type: "text", content: "one\ntwo", start: 0, end: 7 }])
  editor.innerHTML = "<br>"
  expect(parseEditor(editor)).toEqual([{ type: "text", content: "", start: 0, end: 0 }])
})

// autonomous-dev/cloud-front#1201: a plain press on an attachment's mark opens the attachment.
test("a press on a mark names its number; a drag, a selection or plain text do not", () => {
  const editor = document.createElement("div")
  renderEditor(editor, [
    { type: "text", content: "see [Текст 1: 3 строки] now", start: 0, end: 27 },
    { type: "buff-text", id: "a", kind: "paste", text: "a\nb\nc", mark: 1 },
  ])
  const mark = editor.querySelector<HTMLElement>(".composer-mark")!
  expect(pressedMark(editor, mark, { moved: 0, selected: false })).toBe(1)
  expect(pressedMark(editor, mark.firstChild, { moved: 2, selected: false })).toBe(1)
  expect(pressedMark(editor, mark, { moved: 12, selected: false })).toBeUndefined()
  expect(pressedMark(editor, mark, { moved: 0, selected: true })).toBeUndefined()
  expect(pressedMark(editor, editor.firstChild, { moved: 0, selected: false })).toBeUndefined()
  const outside = document.createElement("span")
  outside.className = "composer-mark"
  outside.dataset.mark = "4"
  expect(pressedMark(editor, outside, { moved: 0, selected: false })).toBeUndefined()
})

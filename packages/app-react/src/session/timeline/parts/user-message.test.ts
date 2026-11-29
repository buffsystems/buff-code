// #1002: the person's message reads as Markdown; their own line breaks stay.
import { expect, test } from "bun:test"
import { withBreaks } from "./user-message"

test("a single break becomes a hard one; paragraphs and code fences stay as written", () => {
  expect(withBreaks("**Проверь:**\n1. Воронка\n2. Цены\n\nИтог")).toBe("**Проверь:**  \n1. Воронка  \n2. Цены\n\nИтог")
  expect(withBreaks("Код:\n```js\nlet a\nlet b\n```\nдальше")).toBe("Код:\n```js\nlet a\nlet b\n```\nдальше")
})

// #1146: an attachment stands in the text as its mark; the mark and the attachment go together.
import { describe, expect, test } from "bun:test"
import type { Prompt } from "@opencode/app/react-reuse/composer-schema"
import { attachMarked, dropAttachment, keepMarked } from "./marks"

const text = (prompt: Prompt) => prompt.map((part) => ("content" in part ? part.content : "")).join("")
const image = { type: "image" as const, id: "i1", filename: "a.png", mime: "image/png", blob: { id: "b1", url: "" } }
const paste = { type: "buff-text" as const, id: "t1", kind: "paste" as const, text: "a\nb\nc" }
const quote = { type: "buff-text" as const, id: "q1", kind: "quote" as const, text: "ответ" }
const pdf = { type: "path" as const, id: "p1", filename: "report.pdf", mime: "application/pdf", path: "/tmp/report.pdf" }

describe("attachment marks in the composer", () => {
  test("each kind is named by its mark", () => {
    const named = (part: Parameters<typeof attachMarked>[2], locale: "ru" | "en") =>
      text(attachMarked([{ type: "text", content: "", start: 0, end: 0 }], 0, part, locale).prompt)
    expect(named(image, "ru")).toBe("[Картинка 1] ")
    expect(named(pdf, "ru")).toBe("[Файл 1: report.pdf] ")
    expect(named(paste, "ru")).toBe("[Текст 1: 3 строки] ")
    expect(named(quote, "en")).toBe("[Quote 1: 1 line] ")
    expect(named({ ...pdf, mime: "image/png", filename: "big.png" }, "en")).toBe("[Image 1] ")
    expect(named({ ...image, mime: "application/pdf", filename: "b.pdf" }, "en")).toBe("[File 1: b.pdf] ")
  })

  test("a new attachment's mark goes in at the caret, with the lowest free number", () => {
    const start: Prompt = [{ type: "text", content: "глянь сюда", start: 0, end: 10 }]
    const first = attachMarked(start, 6, image, "ru")
    expect(text(first.prompt)).toBe("глянь [Картинка 1] сюда")
    expect(first.cursor).toBe(19)
    expect(first.prompt.find((part) => part.type === "image")).toMatchObject({ id: "i1", mark: 1 })
    const second = attachMarked(first.prompt, first.cursor, paste, "ru")
    expect(text(second.prompt)).toBe("глянь [Картинка 1] [Текст 2: 3 строки] сюда")
    const without = dropAttachment(second.prompt, "i1")
    expect(text(without)).toBe("глянь [Текст 2: 3 строки] сюда")
    const third = attachMarked(without, 0, quote, "ru")
    expect(text(third.prompt)).toBe("[Цитата 1: 1 строка] глянь [Текст 2: 3 строки] сюда")
  })

  test("removing an attachment takes its mark out of the text, between mention pills too", () => {
    const prompt: Prompt = [
      { type: "text", content: "см. ", start: 0, end: 4 },
      { type: "file", path: "a.ts", content: "@a.ts", start: 4, end: 9 },
      { type: "text", content: " и [Картинка 1] тут", start: 9, end: 28 },
      { ...image, mark: 1 },
    ]
    const next = dropAttachment(prompt, "i1")
    expect(text(next)).toBe("см. @a.ts и тут")
    expect(next.at(-1)).toMatchObject({ type: "text", start: 9, end: 15 })
    expect(next.some((part) => part.type === "image")).toBe(false)
  })

  test("a mark deleted from the text takes its attachment away; unmarked ones stay", () => {
    const prompt: Prompt = [
      { type: "text", content: "только [Текст 2: 3 строки]", start: 0, end: 26 },
      { ...image, mark: 1 },
      { ...paste, mark: 2 },
      pdf,
    ]
    expect(keepMarked(prompt).map((part) => ("id" in part ? part.id : part.type))).toEqual(["text", "t1", "p1"])
    expect(keepMarked(keepMarked(prompt))).toEqual(keepMarked(prompt))
  })
})

// #1146: a picture attached in the middle of the words is sent mentioned there, not at the end.
test("a mark put mid-text is sent at its place", async () => {
  const { buildPromptRequest } = await import("@opencode/app/react-reuse/composer-request")
  const start: Prompt = [{ type: "text", content: "Посмотри на и на лог", start: 0, end: 20 }]
  const placed = attachMarked(start, 11, image, "ru")
  const sent = text(placed.prompt)
  expect(sent).toBe("Посмотри на [Картинка 1] и на лог")
  const marked = placed.prompt.find((part) => part.type === "image")!
  const request = buildPromptRequest({
    prompt: placed.prompt,
    context: [],
    images: [{ ...marked, dataUrl: "data:image/png;base64,AAA" }],
    text: sent,
    sessionDirectory: "/repo",
  })
  expect(request.text).toBe(sent)
  expect(request.files[0]?.mention).toEqual({ start: 12, end: 24, text: "[Картинка 1]" })
})

import { describe, expect, test } from "bun:test"
import {
  deduplicatePromptImages,
  deduplicateVisibleImages,
  heldMarks,
  messagePieces,
  pastedFiles,
  pasteMark,
  placeMarkMentions,
  preserveMentionlessPromptAttachments,
  promptAttachmentLabel,
} from "../../src/prompt/attachment"

describe("prompt attachments", () => {
  test("deduplicates identical inline images while preserving other attachments", () => {
    const files = [
      {
        uri: "data:image/png;base64,AAA",
        name: "first.png",
        mention: { start: 0, end: 9, text: "[Image 1]" },
      },
      { uri: "file:///same", name: "first.txt" },
      { uri: "data:application/pdf;base64,CCC", name: "first.pdf" },
      {
        uri: "data:image/png;base64,BBB",
        name: "second.png",
        mention: { start: 10, end: 19, text: "[Image 2]" },
      },
      {
        uri: "data:image/png;base64,AAA",
        name: "first.png",
        mention: { start: 20, end: 29, text: "[Image 1]" },
      },
      {
        uri: "data:image/png;base64,AAA",
        name: "first.png",
        description: "alternate use",
        mention: { start: 30, end: 39, text: "[Image 1]" },
      },
      { uri: "file:///same", name: "second.txt" },
      { uri: "data:application/pdf;base64,CCC", name: "first.pdf" },
    ]

    expect(deduplicatePromptImages(files)).toEqual([
      files[0],
      files[1],
      files[2],
      files[3],
      files[5],
      files[6],
      files[7],
    ])
    expect(files).toHaveLength(8)
  })

  test("reuses labels for identical image data", () => {
    const first = "data:image/png;base64,AAA"
    const second = "data:image/png;base64,BBB"
    const files = [{ uri: first, mention: { start: 0, end: 9, text: "[Image 1]" } }]

    expect(promptAttachmentLabel(files, { uri: first }, "en")).toBe("[Image 1]")
    expect(promptAttachmentLabel([...files, { ...files[0], mention: undefined }], { uri: second }, "en")).toBe(
      "[Image 2]",
    )
    expect(promptAttachmentLabel([{ uri: first }], { uri: first }, "en")).toBe("[Image 1]")
  })

  // #1146: one count for every kind of attachment in the message, said in the console's language.
  test("numbers a PDF with the pictures and names it by its file", () => {
    const files = [{ uri: "data:image/png;base64,AAA", mention: { start: 0, end: 9, text: "[Image 1]" } }]

    expect(promptAttachmentLabel(files, { uri: "data:application/pdf;base64,BBB", name: "a.pdf" }, "en")).toBe(
      "[File 2: a.pdf]",
    )
    expect(promptAttachmentLabel([], { uri: "data:image/png;base64,AAA" }, "ru")).toBe("[Картинка 1]")
  })

  test("does not reuse a label when attachment metadata differs", () => {
    const uri = "data:image/png;base64,AAA"
    const files = [{ uri, name: "one.png", mention: { start: 0, end: 9, text: "[Image 1]" } }]

    expect(promptAttachmentLabel(files, { uri, name: "two.png" }, "en")).toBe("[Image 2]")
  })

  test("takes the lowest free number, folded pastes included", () => {
    const files = [{ uri: "data:image/png;base64,BBB", mention: { start: 0, end: 9, text: "[Image 2]" } }]

    expect(promptAttachmentLabel(files, { uri: "data:image/png;base64,CCC" }, "en")).toBe("[Image 1]")
    expect(promptAttachmentLabel(files, { uri: "data:image/png;base64,CCC" }, "en", [1])).toBe("[Image 3]")
  })

  test("preserves mentionless attachments when tracked mentions are synchronized", () => {
    const mentionless = { uri: "data:image/png;base64,AAA" }
    const emptyMention = {
      uri: "data:image/png;base64,CCC",
      mention: { start: 0, end: 0, text: "" },
    }
    const mentioned = {
      uri: "data:image/png;base64,BBB",
      mention: { start: 0, end: 9, text: "[Image 1]" },
    }

    const restored = preserveMentionlessPromptAttachments([mentionless, emptyMention, mentioned], [mentioned])
    expect(restored).toEqual([mentionless, emptyMention, mentioned])
    expect(restored.indexOf(mentioned)).toBe(2)

    const another = {
      uri: "data:image/png;base64,DDD",
      mention: { start: 10, end: 19, text: "[Image 2]" },
    }
    expect(preserveMentionlessPromptAttachments([mentioned, mentionless, another], [another, mentioned])).toEqual([
      another,
      mentionless,
      mentioned,
    ])
  })

  test("deduplicates visible inline image cards without dropping durable references", () => {
    const file = {
      data: "AAA",
      mime: "image/png",
      source: { type: "inline" },
      name: "clipboard",
      mention: { text: "[Image 1]" },
    }
    const files = [file, { ...file, mention: { text: "[Image 1]" } }]

    expect(deduplicateVisibleImages(files)).toEqual([file])
    expect(files).toHaveLength(2)

    const distinct = [
      { ...file, mention: { text: "[Image 2]" } },
      { ...file, mention: undefined },
    ]
    expect(deduplicateVisibleImages([file, ...distinct])).toEqual([file, ...distinct])
  })
})

// #1146: a large paste folds into a «[Текст N: M строк]» mark and goes to the model as a text file there.
describe("folded pastes", () => {
  test("a paste's mark: a text block by its lines, a pasted SVG by its name", () => {
    expect(pasteMark("a\nb\nc", [], "ru")).toBe("[Текст 1: 3 строки]")
    expect(pasteMark("<svg/>", [1, 2], "en", "logo.svg")).toBe("[File 3: logo.svg]")
  })

  test("the marks the prompt holds, of files and pastes alike", () => {
    expect(
      heldMarks(
        [{ uri: "data:image/png;base64,A", mention: { start: 0, end: 12, text: "[Картинка 1]" } }, { uri: "file:///a" }],
        [{ text: "x", source: { start: 13, end: 30, text: "[Текст 3: 1 строка]" } }],
      ),
    ).toEqual([1, 3])
  })

  test("a marked paste becomes a text/plain inline file; an old placeholder does not", () => {
    const files = pastedFiles([
      { text: "один\nдва\nтри", source: { start: 0, end: 19, text: "[Текст 1: 3 строки]" } },
      { text: "<svg/>", name: "logo.svg", source: { start: 20, end: 37, text: "[Файл 2: logo.svg]" } },
      { text: "старый", source: { start: 40, end: 60, text: "[Pasted text · 3 lines]" } },
    ])
    expect(files).toEqual([
      {
        uri: `data:text/plain;base64,${Buffer.from("один\nдва\nтри").toString("base64")}`,
        name: "text-1.txt",
        mention: { start: 0, end: 19, text: "[Текст 1: 3 строки]" },
      },
      {
        uri: `data:text/plain;base64,${Buffer.from("<svg/>").toString("base64")}`,
        name: "logo.svg",
        mention: { start: 20, end: 37, text: "[Файл 2: logo.svg]" },
      },
    ])
  })

  test("marks are mentioned where they stand in the sent text, counted in characters", () => {
    const text = "中文 [Картинка 1] и [Текст 2: 3 строки]"
    const placed = placeMarkMentions(text, [
      { uri: "data:image/png;base64,A", mention: { start: 5, end: 17, text: "[Картинка 1]" } },
      { uri: "data:text/plain;base64,B", mention: { start: 0, end: 0, text: "[Текст 2: 3 строки]" } },
      { uri: "file:///a.ts", mention: { start: 30, end: 35, text: "@a.ts" } },
    ])
    expect(placed.map((file) => file.mention)).toEqual([
      { start: 3, end: 15, text: "[Картинка 1]" },
      { start: 18, end: 37, text: "[Текст 2: 3 строки]" },
      { start: 30, end: 35, text: "@a.ts" },
    ])
  })
})

// #1146: a sent message shows its attachments' marks highlighted; a mark typed by hand stays words.
test("a sent message's text splits into words and the marks its files hold", () => {
  const files = [{ mention: { text: "[Картинка 1]" } }, { mention: { text: "@a.ts" } }, {}]
  expect(messagePieces("до [Картинка 1] после [Картинка 9]", files)).toEqual([
    { text: "до " },
    { text: "[Картинка 1]", mark: 1 },
    { text: " после [Картинка 9]" },
  ])
  expect(messagePieces("просто", [])).toEqual([{ text: "просто" }])
})

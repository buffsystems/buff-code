// Чипы поля ввода (#459): большая вставка, цитата из ответа и почему вложение уходит так, как уходит.
import { describe, expect, test } from "bun:test"
import { BuffI18n } from "../src/buff-i18n.js"
import { BuffComposerParts } from "../src/buff-composer-parts.js"

const ru: BuffI18n.T = (text, params) => BuffI18n.t("ru", text, params)
const ruN: BuffI18n.N = (count, forms, params) => BuffI18n.n("ru", count, forms, params)

describe("a large paste", () => {
  test("from three lines or more than 150 characters — the console's threshold, one rule for both", () => {
    expect(BuffComposerParts.isLargePaste("одна\nдве")).toBe(false)
    expect(BuffComposerParts.isLargePaste("одна\nдве\nтри")).toBe(true)
    expect(BuffComposerParts.isLargePaste("а".repeat(150))).toBe(false)
    expect(BuffComposerParts.isLargePaste("а".repeat(151))).toBe(true)
  })
  test("is said with its size", () => {
    expect(BuffComposerParts.pasteLabel("а\nб\nв", ru, ruN)).toBe("Вставленный текст · 3 строки")
    expect(BuffComposerParts.pasteLabel("x\n".repeat(560) + "x", ru, ruN)).toBe("Вставленный текст · 561 строка")
    expect(BuffComposerParts.pasteLabel("x\n".repeat(4) + "x", ru, ruN)).toBe("Вставленный текст · 5 строк")
  })
})

describe("a quote from an answer", () => {
  test("is labelled and goes to the model as a quote, whole", () => {
    expect(BuffComposerParts.quoteLabel("одна строка", ru, ruN)).toBe("Из ответа · 1 строка")
    expect(BuffComposerParts.pasteLabel("а\nб\nв")).toBe("Pasted text · 3 lines")
    expect(BuffComposerParts.quoteBlock("первая\nвторая")).toBe("> первая\n> вторая")
  })
})

describe("what goes to the model", () => {
  test("pasted text — whole, in its own block; quotes — as quotes", () => {
    expect(
      BuffComposerParts.appendTo("Посмотри", [
        { kind: "paste", text: "строка 1\nстрока 2\nстрока 3" },
        { kind: "quote", text: "так сказала модель" },
      ]),
    ).toBe("Посмотри\n\nстрока 1\nстрока 2\nстрока 3\n\n> так сказала модель")
  })
  test("nothing extra — the text as it was", () => {
    expect(BuffComposerParts.appendTo("Привет", [])).toBe("Привет")
  })
})

describe("why an attachment goes the way it goes", () => {
  test("the model reads it itself — nothing to say", () => {
    expect(BuffComposerParts.attachmentNote({ route: "inline", mime: "image/png", size: 1000 })).toBeUndefined()
  })
  test("the model does not read this type — its tools open the file", () => {
    expect(ru(BuffComposerParts.attachmentNote({ route: "file", mime: "image/png", size: 1000, reason: "type" })!)).toBe(
      "Модель не читает картинки сама — откроет файл инструментами.",
    )
    expect(
      ru(BuffComposerParts.attachmentNote({ route: "file", mime: "application/zip", size: 1000, reason: "type" })!),
    ).toBe("Модель прочитает этот файл инструментами.")
  })
  test("too large to travel inside the request — goes as a file", () => {
    expect(
      ru(BuffComposerParts.attachmentNote({ route: "file", mime: "image/png", size: 25 * 1024 * 1024, reason: "size" })!),
    ).toBe("Больше 20 МБ — уйдёт файлом, модель откроет его инструментами.")
  })
})

test("every attachment note has a Russian translation", () => {
  const notes = [
    BuffComposerParts.attachmentNote({ route: "file", mime: "image/png", size: 1, reason: "type" })!,
    BuffComposerParts.attachmentNote({ route: "file", mime: "application/pdf", size: 1, reason: "type" })!,
    BuffComposerParts.attachmentNote({ route: "file", mime: "text/plain", size: 1, reason: "type" })!,
    BuffComposerParts.attachmentNote({ route: "file", mime: "image/png", size: 1, reason: "size" })!,
  ]
  for (const note of notes) expect(ru(note)).not.toBe(note)
})

// #1146: вложение стоит в тексте меткой там, куда его положили; правила — те же, что в @buff/ui.
describe("attachment marks", () => {
  test("name a picture, a file, a text block and a quote in the chat language", () => {
    expect(BuffComposerParts.markLabel({ kind: "image", n: 1 }, "ru")).toBe("[Картинка 1]")
    expect(BuffComposerParts.markLabel({ kind: "file", n: 2, name: "report.pdf" }, "ru")).toBe("[Файл 2: report.pdf]")
    expect(BuffComposerParts.markLabel({ kind: "text", n: 3, lines: 120 }, "ru")).toBe("[Текст 3: 120 строк]")
    expect(BuffComposerParts.markLabel({ kind: "text", n: 1, lines: 3 }, "ru")).toBe("[Текст 1: 3 строки]")
    expect(BuffComposerParts.markLabel({ kind: "text", n: 1, lines: 21 }, "ru")).toBe("[Текст 1: 21 строка]")
    expect(BuffComposerParts.markLabel({ kind: "text", n: 1, lines: 12 }, "ru")).toBe("[Текст 1: 12 строк]")
    expect(BuffComposerParts.markLabel({ kind: "quote", n: 4, lines: 3 }, "ru")).toBe("[Цитата 4: 3 строки]")
    expect(BuffComposerParts.markLabel({ kind: "image", n: 1 }, "en")).toBe("[Image 1]")
    expect(BuffComposerParts.markLabel({ kind: "file", n: 2, name: "report.pdf" }, "en")).toBe("[File 2: report.pdf]")
    expect(BuffComposerParts.markLabel({ kind: "text", n: 2, lines: 1 }, "en")).toBe("[Text 2: 1 line]")
    expect(BuffComposerParts.markLabel({ kind: "quote", n: 4, lines: 3 }, "en")).toBe("[Quote 4: 3 lines]")
  })

  test("keep a file name from closing the mark early", () => {
    expect(BuffComposerParts.markLabel({ kind: "file", n: 1, name: "a]b\nc.txt" }, "en")).toBe("[File 1: a)b c.txt]")
  })

  test("are found in either language, with their place and number", () => {
    const text = "Сравни [Картинка 1] и [Image 2], вот лог [Текст 3: 40 строк]."
    expect(BuffComposerParts.findMarks(text)).toEqual([
      { start: 7, end: 19, n: 1, kind: "image", label: "[Картинка 1]" },
      { start: 22, end: 31, n: 2, kind: "image", label: "[Image 2]" },
      { start: 41, end: 60, n: 3, kind: "text", label: "[Текст 3: 40 строк]", detail: "40 строк" },
    ])
    expect(BuffComposerParts.findMarks("см. [Quote 1: 4 lines]")[0]).toMatchObject({ kind: "quote", n: 1 })
  })

  test("a Markdown link and plain brackets are no marks", () => {
    expect(BuffComposerParts.findMarks("[Файл 1](https://x.y) [заметка] [Картинка]")).toEqual([])
  })

  test("a new attachment takes the lowest free number", () => {
    expect(BuffComposerParts.nextMarkNumber([])).toBe(1)
    expect(BuffComposerParts.nextMarkNumber([1, 2])).toBe(3)
    expect(BuffComposerParts.nextMarkNumber([1, 3])).toBe(2)
  })

  test("a mark goes in at the caret, a space between it and the words it would touch", () => {
    expect(BuffComposerParts.insertMark("глянь сюда", 6, "[Картинка 1]")).toEqual({
      text: "глянь [Картинка 1] сюда",
      caret: 19,
    })
    expect(BuffComposerParts.insertMark("глянь", 5, "[Картинка 1]")).toEqual({ text: "глянь [Картинка 1] ", caret: 19 })
    expect(BuffComposerParts.insertMark("", 0, "[Картинка 1]")).toEqual({ text: "[Картинка 1] ", caret: 13 })
    expect(BuffComposerParts.insertMark("до\nпосле", 3, "[Image 1]")).toEqual({ text: "до\n[Image 1] после", caret: 13 })
  })

  test("a removed attachment takes its mark and one space beside it out of the text", () => {
    expect(BuffComposerParts.dropMark("глянь [Картинка 1] сюда", 1)).toBe("глянь сюда")
    expect(BuffComposerParts.dropMark("[Картинка 1] сюда", 1)).toBe("сюда")
    expect(BuffComposerParts.dropMark("[Image 2] и [Картинка 1]", 1)).toBe("[Image 2] и")
    expect(BuffComposerParts.dropMark("просто текст", 1)).toBe("просто текст")
  })

  test("a text block's length counts its lines", () => {
    expect(BuffComposerParts.lineCount("одна")).toBe(1)
    expect(BuffComposerParts.lineCount("а\nб\nв")).toBe(3)
  })
})

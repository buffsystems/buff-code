import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { copyFile, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import * as docx from "docx"
import JSZip from "jszip"
import { OfficeServer } from "../src/server.js"
import { OfficeWord } from "../src/word/index.js"
import { WordCheck } from "../src/word/check.js"
import { WordDocument } from "../src/word/document.js"
import { WordRead } from "../src/word/read.js"
import type { OfficeXml } from "../src/xml.js"

let dir = ""
let source = ""
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "office-word-"))
  source = path.join(dir, "source.docx")
  const document = new docx.Document({
    numbering: {
      config: [{ reference: "bullets", levels: [{ level: 0, format: docx.LevelFormat.BULLET, text: "•" }] }],
    },
    sections: [
      {
        children: [
          new docx.Paragraph({ text: "Договор поставки", heading: docx.HeadingLevel.HEADING_1 }),
          // A phrase split over runs with the same formatting, as Word leaves it after edits.
          new docx.Paragraph({
            children: [new docx.TextRun("Срок оплаты — "), new docx.TextRun("30 дн"), new docx.TextRun("ей с даты счёта.")],
          }),
          new docx.Paragraph({ children: [new docx.TextRun({ text: "Штраф", bold: true }), new docx.TextRun(" 5% в день.")] }),
          new docx.Paragraph({ text: "Первый пункт", numbering: { reference: "bullets", level: 0 } }),
          new docx.Table({
            rows: [
              new docx.TableRow({
                children: [new docx.TableCell({ children: [new docx.Paragraph("Товар")] }), new docx.TableCell({ children: [new docx.Paragraph("Цена")] })],
              }),
            ],
          }),
        ],
      },
    ],
  })
  await Bun.write(source, await docx.Packer.toBuffer(document))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

async function copy(name: string) {
  const file = path.join(dir, name)
  await copyFile(source, file)
  return file
}

describe("read", () => {
  test("headings, numbered paragraphs, lists and tables", async () => {
    const text = await WordRead.read(source)
    expect(text).toContain("¶0 ## Договор поставки")
    expect(text).toContain("¶1 Срок оплаты — 30 дней с даты счёта.")
    expect(text).toContain("¶3 - Первый пункт")
    expect(text).toContain("| ¶4 Товар | ¶5 Цена |")
  })
})

describe("editing", () => {
  test("a phrase split over runs is replaced in place", async () => {
    const file = await copy("plain.docx")
    const doc = await WordDocument.open(file)
    expect(doc.replace("30 дней", "45 дней")).toBe(1)
    await doc.save()
    expect((await WordDocument.open(file)).paragraphs()[1].text).toBe("Срок оплаты — 45 дней с даты счёта.")
  })

  test("a tracked replacement passes the redline check and accepts or rejects cleanly", async () => {
    const file = await copy("tracked.docx")
    const doc = await WordDocument.open(file)
    doc.replace("30 дней", "45 дней", { author: "Юрист" })
    await doc.save()
    const text = await WordRead.read(file)
    expect(text).toContain("Tracked changes by: Юрист")
    expect(text).toContain("Срок оплаты — {-30-}{+45+} дней с даты счёта.")
    const report = await WordCheck.check(file, source, "Юрист")
    expect(report).toMatchObject({ status: "ok", problems: [], untracked_changes: [] })
    expect(report.tracked_changes).toEqual({ insertions: 1, deletions: 1, authors: ["Юрист"] })

    const accepted = await WordDocument.open(file)
    accepted.acceptAll()
    expect(accepted.paragraphs()[1].text).toBe("Срок оплаты — 45 дней с даты счёта.")
    const rejected = await WordDocument.open(file)
    rejected.rejectAll()
    expect(rejected.paragraphs()[1].text).toBe("Срок оплаты — 30 дней с даты счёта.")
  })

  test("an edit made without tracking is caught against the original", async () => {
    const file = await copy("sneaky.docx")
    const doc = await WordDocument.open(file)
    doc.replace("5%", "1%")
    await doc.save()
    const report = await WordCheck.check(file, source, "Юрист")
    expect(report.status).toBe("problems_found")
    expect(report.untracked_changes).toEqual([{ paragraph: 2, original: "Штраф 5% в день.", now: "Штраф 1% в день." }])
  })

  test("comments and replies are anchored and pass the check", async () => {
    const file = await copy("comments.docx")
    const doc = await WordDocument.open(file)
    const first = await doc.comment("5% в день", "Слишком высокий штраф", { author: "Юрист" })
    const reply = await doc.comment("5% в день", "Согласны снизить", { author: "Поставщик", parent: first })
    await doc.save()
    expect([first, reply]).toEqual([0, 1])
    const report = await WordCheck.check(file)
    expect(report).toMatchObject({ status: "ok", problems: [], comments: 2 })
    const text = await WordRead.read(file)
    expect(text).toContain("[comment 0] Юрист: Слишком высокий штраф")
    expect(text).toContain("[comment 1] Поставщик: Согласны снизить")
    expect(text).toContain("¶2 Штраф 5% в день[comment 0][comment 1].")
    const zip = await JSZip.loadAsync(await Bun.file(file).arrayBuffer())
    expect(Object.values(zip.files).filter((item) => item.dir)).toEqual([])
  })

  test("a missing phrase is an error that says so", async () => {
    const doc = await WordDocument.open(source)
    expect(() => doc.replace("нет такого", "x")).toThrow('"нет такого" was not found')
  })
})

describe("found defects", () => {
  test("a table of contents does not shift paragraph numbers, and tabs inside a run are text", async () => {
    const file = path.join(dir, "toc.docx")
    const made = new docx.Document({
      features: { updateFields: true },
      sections: [
        {
          children: [
            new docx.TableOfContents("Contents", { hyperlink: true, headingStyleRange: "1-3" }),
            new docx.Paragraph({ text: "Раздел", heading: docx.HeadingLevel.HEADING_1 }),
            new docx.Paragraph({ children: [new docx.TextRun({ children: ["Имя:", new docx.Tab(), "Значение"] })] }),
          ],
        },
      ],
    })
    await Bun.write(file, await docx.Packer.toBuffer(made))
    const doc = await WordDocument.open(file)
    const numbered = doc.paragraphs().find((item) => item.text.startsWith("Имя:"))!
    expect(numbered.text).toBe("Имя:\tЗначение")
    expect(await WordRead.read(file)).toContain(`¶${numbered.index} Имя:\tЗначение`)
    expect(doc.replace("Значение", "Иван", { author: "A" })).toBe(1)
    expect(await doc.comment("Имя:", "Проверить", { author: "A" })).toBe(0)
    await doc.save()
    expect(await WordCheck.check(file)).toMatchObject({ status: "ok", problems: [] })
    expect((await WordDocument.open(file)).paragraphs()[numbered.index].text).toBe("Имя:\tИван")
  })

  test("text that runs into a tracked change is named as such, and replies need no anchor", async () => {
    const file = await copy("crossing.docx")
    const doc = await WordDocument.open(file)
    doc.replace("30 дней", "45 дней", { author: "A" })
    expect(() => doc.replace("— 45 дней с", "x")).toThrow("crosses a tracked change")
    const first = await doc.comment("Штраф", "Почему так?", { author: "A" })
    doc.replace("Штраф", "Пеня", { author: "B" })
    expect(await doc.comment("", "Так решили", { author: "B", parent: first })).toBe(first + 1)
    await doc.save()
    expect(await WordCheck.check(file)).toMatchObject({ status: "ok", problems: [], comments: 2 })
  })

  test("untracked changes: earlier changes by the same author and inserted paragraphs are not false alarms", async () => {
    const earlier = await copy("earlier.docx")
    const first = await WordDocument.open(earlier)
    first.replace("Штраф", "Пеня", { author: "Юрист" })
    await first.save()
    const later = path.join(dir, "later.docx")
    const second = await WordDocument.open(earlier)
    second.replace("30 дней", "45 дней", { author: "Юрист" })
    const added = second.paragraph(1).cloneNode(true) as OfficeXml.Element
    second.paragraph(1).parentNode!.insertBefore(added, second.paragraph(1))
    await second.save(later)
    const report = await WordCheck.check(later, earlier, "Юрист")
    // Two equal paragraphs: either may be called the inserted one.
    expect(report.untracked_changes).toHaveLength(1)
    expect(report.untracked_changes?.[0]).toMatchObject({ original: null, now: "Срок оплаты — 30 дней с даты счёта." })
  })
})

describe("untracked change numbers", () => {
  test("count paragraphs of the checked file, tracked insertions above included", async () => {
    const file = await copy("numbers.docx")
    const doc = await WordDocument.open(file)
    // A tracked inserted paragraph at the top: rejecting it removes it.
    const added = doc.paragraph(0).cloneNode(true) as OfficeXml.Element
    const mark = doc.document.createElementNS(added.namespaceURI, "w:ins")
    mark.setAttribute("w:id", "900")
    mark.setAttribute("w:author", "Юрист")
    for (const run of Array.from(added.getElementsByTagName("w:r"))) {
      run.parentNode!.insertBefore(mark.cloneNode(false), run).appendChild(run)
    }
    const properties = added.getElementsByTagName("w:pPr")[0] ?? added.insertBefore(doc.document.createElementNS(added.namespaceURI, "w:pPr"), added.firstChild)
    const runProperties = properties.appendChild(doc.document.createElementNS(added.namespaceURI, "w:rPr"))
    runProperties.appendChild(mark.cloneNode(false))
    doc.paragraph(0).parentNode!.insertBefore(added, doc.paragraph(0))
    doc.replace("5%", "1%")
    await doc.save()
    const report = await WordCheck.check(file, source, "Юрист")
    expect(report.untracked_changes).toEqual([{ paragraph: 3, original: "Штраф 5% в день.", now: "Штраф 1% в день." }])
  })
})

describe("check", () => {
  test("deleted text left in w:t is reported", async () => {
    const file = await copy("broken.docx")
    const doc = await WordDocument.open(file)
    doc.replace("Штраф", "Пеня", { author: "A" })
    const deleted = doc.document.getElementsByTagName("w:delText")[0]!
    const wrong = doc.document.createElementNS(deleted.namespaceURI, "w:t")
    wrong.appendChild(doc.document.createTextNode("Штраф"))
    deleted.parentNode!.replaceChild(wrong, deleted)
    await doc.save()
    const report = await WordCheck.check(file)
    expect(report.problems).toEqual(['deleted text "Штраф" is in w:t; inside w:del it must be w:delText'])
  })
})

describe("server", () => {
  test("tools are listed with descriptions and run sees docx and the editor", async () => {
    expect(OfficeServer.listing(OfficeWord.app).map((tool) => tool.name)).toEqual(["read", "run", "check", "preview"])
    const file = path.join(dir, "made.docx")
    const result = await OfficeServer.call(OfficeWord.app, "run", {
      code: `const d = new docx.Document({ sections: [{ children: [new docx.Paragraph("Привет")] }] })
await Bun.write(${JSON.stringify(file)}, await docx.Packer.toBuffer(d))
const doc = await word.open(${JSON.stringify(file)}); return doc.paragraphs()`,
    })
    expect(result.isError).toBe(false)
    expect(result.content[0]).toMatchObject({ type: "text" })
    expect((result.content[0] as { text: string }).text).toContain("Привет")
  })
})

describe("replace changes only the words that differ", () => {
  test("a phrase over bold and plain runs: the bold word stays as it was, the new word takes its neighbour's format", async () => {
    const file = await copy("narrow.docx")
    const doc = await WordDocument.open(file)
    expect(doc.replace("Штраф 5% в день.", "Штраф 1% в день.", { author: "Юрист" })).toBe(1)
    await doc.save()
    const xml = await (await JSZip.loadAsync(await Bun.file(file).arrayBuffer())).file("word/document.xml")!.async("string")
    const between = (tag: string) => [...xml.matchAll(new RegExp(`<w:${tag} [^>]*>(.*?)</w:${tag}>`, "g"))].map((m) => m[1])
    expect(between("del").map((inner) => inner.replace(/<[^>]+>/g, ""))).toEqual(["5%"])
    expect(between("ins").map((inner) => inner.replace(/<[^>]+>/g, ""))).toEqual(["1%"])
    expect(between("ins")[0]).not.toContain("<w:b/>")
    expect(xml).toMatch(/<w:b\/>.*?<w:t[^>]*>Штраф<\/w:t>/)
  })
  test("narrowing: word boundaries, whole phrase when only one side differs", () => {
    expect(WordDocument.narrow("в течение 30 дней", "в течение 14 дней")).toEqual({ before: 10, after: 5, find: "30", replacement: "14" })
    expect(WordDocument.narrow("abc", "abd")).toEqual({ before: 0, after: 0, find: "abc", replacement: "abd" })
    expect(WordDocument.narrow("Москвы.", "Москвы")).toEqual({ before: 0, after: 0, find: "Москвы.", replacement: "Москвы" })
  })
})

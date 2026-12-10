import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { copyFile, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import PptxGenJS from "pptxgenjs"
import { OfficeServer } from "../src/server.js"
import { OfficePowerPoint } from "../src/powerpoint/index.js"
import { PowerPointCheck } from "../src/powerpoint/check.js"
import { PowerPointDeck } from "../src/powerpoint/deck.js"
import { PowerPointRead } from "../src/powerpoint/read.js"

let dir = ""
let source = ""
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "office-pptx-"))
  source = path.join(dir, "source.pptx")
  const pres = new PptxGenJS()
  pres.layout = "LAYOUT_16x9"
  const first = pres.addSlide()
  first.addText("Квартальный отчёт", { x: 0.5, y: 0.5, w: 9, h: 1, fontSize: 36, isTextBox: true, objectName: "Title" })
  first.addNotes("Начать с выручки")
  const second = pres.addSlide()
  second.addText("Выручка выросла на 12%", { x: 0.5, y: 0.5, w: 9, h: 1, isTextBox: true, objectName: "Headline" })
  second.addChart(pres.ChartType.bar, [{ name: "Выручка", labels: ["Q1", "Q2"], values: [10, 12] }], { x: 0.5, y: 1.8, w: 6, h: 3.5 })
  const third = pres.addSlide()
  third.addText("Итоги", { x: 0.5, y: 0.5, w: 9, h: 1, isTextBox: true, objectName: "Summary" })
  await pres.writeFile({ fileName: source })
})
afterAll(() => rm(dir, { recursive: true, force: true }))

async function copy(name: string) {
  const file = path.join(dir, name)
  await copyFile(source, file)
  return file
}

describe("read", () => {
  test("slides, shapes with positions, charts and notes", async () => {
    const text = await PowerPointRead.read(source)
    expect(text).toContain("Slide size: 10 × 5.63 in")
    expect(text).toContain('## Slide 1 — ppt/slides/slide1.xml')
    expect(text).toContain('- "Title" (shape) @ 0.5,0.5 9×1 in')
    expect(text).toContain("Квартальный отчёт")
    expect(text).toContain("Notes: Начать с выручки")
    expect(text).toMatch(/chart barChart \(ppt\/charts\/chart\d+\.xml\).*Выручка \[10, 12\]/)
  })
})

describe("editing", () => {
  test("duplicate, move and remove keep the package consistent", async () => {
    const file = await copy("edit.pptx")
    const deck = await PowerPointDeck.open(file)
    expect(await deck.duplicate(1)).toBe(2)
    await deck.move(4, 1)
    await deck.remove(4)
    await deck.save()
    const again = await PowerPointDeck.open(file)
    const slides = await again.slides()
    expect(slides.map((slide) => slide.index)).toEqual([1, 2, 3])
    const report = await PowerPointCheck.check(file)
    expect(report).toMatchObject({ status: "ok", slides: 3, problems: [], layout: [] })
    const text = await PowerPointRead.read(file)
    expect(text.indexOf("Итоги")).toBeLessThan(text.indexOf("Квартальный отчёт"))
    expect(text).not.toContain("Выручка выросла")
    expect(again.pkg.parts().filter((part) => part.startsWith("ppt/charts/chart") && part.endsWith(".xml"))).toEqual([])
  })

  test("text is replaced in place and the theme is recoloured", async () => {
    const file = await copy("text.pptx")
    const deck = await PowerPointDeck.open(file)
    expect(await deck.replaceText("12%", "15%")).toBe(1)
    await deck.applyTheme({ name: "Отчёт", colors: { accent1: "B85042" }, headFontFace: "Cambria" })
    await deck.save()
    expect(await PowerPointRead.read(file)).toContain("Выручка выросла на 15%")
    const theme = await (await PowerPointDeck.open(file)).pkg.text("ppt/theme/theme1.xml")
    expect(theme).toContain('<a:accent1><a:srgbClr val="B85042"/></a:accent1>')
    expect(theme).toContain('typeface="Cambria"')
    await expect(deck.replaceText("нет такого", "x")).rejects.toThrow('"нет такого" was not found')
  })
})

describe("found defects", () => {
  test("a deck with sections opens, and slide edits keep the section list in step", async () => {
    const file = path.join(dir, "sections.pptx")
    const pres = new PptxGenJS()
    pres.addSection({ title: "Начало" })
    pres.addSlide({ sectionTitle: "Начало" }).addText("Один", { x: 1, y: 1, w: 4, h: 1 })
    pres.addSection({ title: "Конец" })
    pres.addSlide({ sectionTitle: "Конец" }).addText("Два", { x: 1, y: 1, w: 4, h: 1 })
    pres.addSlide({ sectionTitle: "Конец" }).addText("Три", { x: 1, y: 1, w: 4, h: 1 })
    await pres.writeFile({ fileName: file })
    const deck = await PowerPointDeck.open(file)
    expect((await deck.slides()).length).toBe(3)
    await deck.duplicate(1)
    await deck.remove(3)
    await deck.move(3, 1)
    await deck.save()
    const xml = await (await PowerPointDeck.open(file)).pkg.text("ppt/presentation.xml")
    const main = [...xml.matchAll(/<p:sldId [^>]*id="(\d+)"/g)].map((match) => match[1])
    const sections = [...xml.matchAll(/<p14:sldId [^>]*id="(\d+)"/g)].map((match) => match[1])
    expect(main).toHaveLength(3)
    expect([...sections].sort()).toEqual([...main].sort())
    expect(await PowerPointCheck.check(file)).toMatchObject({ status: "ok" })
  })

  test("spaces at run edges are kept, and themes need a name", async () => {
    const file = path.join(dir, "spaces.pptx")
    const pres = new PptxGenJS()
    pres.addSlide().addText(
      [
        { text: "Revenue: ", options: { bold: true } },
        { text: "XX", options: {} },
      ],
      { x: 1, y: 1, w: 6, h: 1 },
    )
    await pres.writeFile({ fileName: file })
    const deck = await PowerPointDeck.open(file)
    expect(await deck.replaceText("Revenue:", "Sales:")).toBe(1)
    await deck.save()
    expect(await PowerPointRead.read(file)).toContain("Sales: XX")
    await expect(deck.applyTheme({ name: "", colors: { accent1: "112233" } })).rejects.toThrow("needs a name")
  })

  test("library warnings reach the result, not the protocol stream", async () => {
    const result = await OfficeServer.call(OfficePowerPoint.app, "run", { code: 'console.warn("from a library"); return 1' })
    expect((result.content[0] as { text: string }).text).toBe("from a library\n1")
  })
})

describe("check", () => {
  test("off-slide, overlapping and placeholder text are reported", () => {
    const problems = PowerPointCheck.layoutProblems(
      [
        { name: "A", x: 0.5, y: 0.5, w: 9.8, h: 1, text: "Заголовок" },
        { name: "B", x: 1, y: 1, w: 3, h: 1, text: "Lorem ipsum" },
      ],
      10,
      5.625,
    )
    expect(problems).toEqual([
      '"A" is 0.3 in past the right edge',
      '"B" still has placeholder text: "Lorem ipsum"',
      'text boxes "A" and "B" overlap by 3×0.5 in',
    ])
  })

  test("chart faults PowerPoint refuses are named", () => {
    const xml = `<c:chartSpace><c:barChart><c:grouping val="stacked"/><c:ser><c:order val="0"/></c:ser><c:ser><c:order val="0"/></c:ser><c:dLbls><c:dLblPos val="outEnd"/></c:dLbls><c:axId val="1"/><c:axId val="9"/></c:barChart><c:catAx><c:axId val="1"/></c:catAx><c:valAx><c:axId val="2"/><c:crossesAt val="autoZero"/></c:valAx></c:chartSpace>`
    const problems = PowerPointCheck.chartProblems("ppt/charts/chart1.xml", xml)
    expect(problems).toHaveLength(4)
    expect(problems.join("\n")).toContain('dLblPos="outEnd"')
    expect(problems.join("\n")).toContain("only 1 are declared")
    expect(problems.join("\n")).toContain('<c:crossesAt val="autoZero"> is not a number')
    expect(problems.join("\n")).toContain("share <c:order> 0")
  })
})

describe("server", () => {
  test("run sees pptxgenjs and the deck editor", async () => {
    expect(OfficeServer.listing(OfficePowerPoint.app).map((tool) => tool.name)).toEqual(["read", "run", "check", "preview"])
    const file = path.join(dir, "made.pptx")
    const result = await OfficeServer.call(OfficePowerPoint.app, "run", {
      code: `const pres = new PptxGenJS(); pres.addSlide().addText("Привет", { x: 1, y: 1, w: 4, h: 1 })
await pres.writeFile({ fileName: ${JSON.stringify(file)} })
const deck = await powerpoint.open(${JSON.stringify(file)}); return (await deck.slides()).length`,
    })
    expect(result.isError).toBe(false)
    expect((result.content[0] as { text: string }).text).toContain("1")
  })
})

describe("empty charts", () => {
  test("an unknown chart type gives a chart with no plot, and the check says so", async () => {
    const file = path.join(dir, "empty-chart.pptx")
    const pres = new PptxGenJS()
    const slide = pres.addSlide()
    slide.addChart("column" as PptxGenJS.CHART_NAME, [{ name: "x", labels: ["2023", "2024"], values: [1, 2] }], { x: 1, y: 1, w: 5, h: 3 })
    slide.addChart(pres.ChartType.bar, [{ name: "x", labels: ["2023", "2024"], values: [1, 2] }], { x: 6, y: 1, w: 3, h: 3, barDir: "col" })
    await pres.writeFile({ fileName: file })
    const report = await PowerPointCheck.check(file)
    expect(report.problems.filter((problem) => problem.includes("no plot"))).toHaveLength(1)
    expect(report.problems.filter((problem) => problem.includes("no data series"))).toHaveLength(0)
  })
})

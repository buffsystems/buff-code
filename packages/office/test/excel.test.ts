import { OfficeCheck } from "../src/check.js"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import ExcelJS from "exceljs"
import { ExcelAddress } from "../src/excel/address.js"
import { ExcelCalc } from "../src/excel/calc.js"
import { ExcelTables } from "../src/excel/tables.js"
import { ExcelCheck } from "../src/excel/check.js"
import { ExcelRead } from "../src/excel/read.js"
import { ExcelWorkbook } from "../src/excel/workbook.js"
import { OfficePackage } from "../src/package.js"
import { OfficeExcel } from "../src/excel/index.js"
import { OfficeServer } from "../src/server.js"

let dir = ""
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "office-excel-"))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

async function book(name: string, fill: (workbook: ExcelJS.Workbook) => void) {
  const workbook = new ExcelJS.Workbook()
  fill(workbook)
  const file = path.join(dir, name)
  await workbook.xlsx.writeFile(file)
  return file
}

async function values(file: string, sheet: string) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(file)
  return workbook.getWorksheet(sheet)!
}

describe("addresses", () => {
  test("column names round-trip", () => {
    for (const [number, name] of [
      [1, "A"],
      [26, "Z"],
      [27, "AA"],
      [702, "ZZ"],
      [703, "AAA"],
    ] as const) {
      expect(ExcelAddress.columnName(number)).toBe(name)
      expect(ExcelAddress.columnNumber(name)).toBe(number)
    }
  })

  test("shift moves relative references only", () => {
    expect(ExcelAddress.shift("A1*2+$B$1+C$3+$D4", 2, 1)).toBe("B3*2+$B$1+D$3+$D6")
    expect(ExcelAddress.shift('LOG10(A1)&"A1"', 1, 0)).toBe('LOG10(A2)&"A1"')
    expect(ExcelAddress.shift("Data!A1:B2", 1, 1)).toBe("Data!B2:C3")
    expect(ExcelAddress.shift("A1", -1, 0)).toBe("#REF!")
  })

  test("range accepts whole columns and rows", () => {
    const bounds = { row: 50, column: 5 }
    expect(ExcelAddress.range("B:C", bounds)).toEqual({ from: { row: 1, column: 2 }, to: { row: 50, column: 3 } })
    expect(ExcelAddress.range("3:4", bounds)).toEqual({ from: { row: 3, column: 1 }, to: { row: 4, column: 5 } })
    expect(ExcelAddress.range("C5:A1", bounds)).toEqual({ from: { row: 1, column: 1 }, to: { row: 5, column: 3 } })
  })
})

describe("check", () => {
  test("recalculates, writes values and keeps formulas", async () => {
    const file = await book("model.xlsx", (workbook) => {
      const inputs = workbook.addWorksheet("Inputs Sheet")
      inputs.getCell("A1").value = 10
      inputs.getCell("A2").value = 0
      const model = workbook.addWorksheet("Model")
      model.getCell("A1").value = { formula: "'Inputs Sheet'!A1*2" } as ExcelJS.CellFormulaValue
      model.getCell("A2").value = { formula: "'Inputs Sheet'!A1/'Inputs Sheet'!A2" } as ExcelJS.CellFormulaValue
      model.getCell("A3").value = { formula: "IFERROR(A2,0)" } as ExcelJS.CellFormulaValue
      model.getCell("A4").value = { formula: '_xlfn.TEXTJOIN("-",TRUE,"a","b")' } as ExcelJS.CellFormulaValue
      model.getCell("A5").value = { formula: "NOSUCHFN(1)" } as ExcelJS.CellFormulaValue
      model.getCell("A6").value = { formula: "A6+1" } as ExcelJS.CellFormulaValue
      model.getCell("A7").value = { formula: 'GETPIVOTDATA("x",A1)', result: 5 } as ExcelJS.CellFormulaValue
      model.getCell("C1").value = { formula: "MAX('Inputs Sheet'!A1:A2)+SUMIFS('Inputs Sheet'!A1:A2,'Inputs Sheet'!A1:A2,\">5\")" } as ExcelJS.CellFormulaValue
      model.getCell("B1").value = { formula: "'Inputs Sheet'!A1+1" } as ExcelJS.CellFormulaValue
      model.getCell("B2").value = { sharedFormula: "B1" } as ExcelJS.CellSharedFormulaValue
    })
    const report = await ExcelCheck.check(file, true)
    expect(report.total_formulas).toBe(10)
    expect(report.status).toBe("errors_found")
    expect(report.error_summary["#DIV/0!"]?.locations).toEqual(["Model!A2"])
    expect(report.error_summary["#REF!"]?.details?.["Model!A6"]).toBe("circular reference")
    expect(report.error_summary["#NAME?"]?.details?.["Model!A5"]).toBe("unknown function NOSUCHFN")
    // A real Excel function the engine lacks is left to Excel; dependants use the stored value.
    expect(report.not_computed).toEqual([{ cell: "Model!A7", formula: '=GETPIVOTDATA("x",A1)', reason: "function GETPIVOTDATA" }])

    const sheet = await values(file, "Model")
    expect(sheet.getCell("A1").value).toEqual({ formula: "'Inputs Sheet'!A1*2", result: 20 })
    // ExcelJS drops a zero result when reading; our reader shows what the file holds.
    const stored = (await ExcelWorkbook.load(await OfficePackage.open(file))).sheets[1].cells.get("A3")
    expect(stored).toMatchObject({ formula: "IFERROR(A2,0)", value: 0 })
    expect((sheet.getCell("A4").value as ExcelJS.CellFormulaValue).result).toBe("a-b")
    expect((sheet.getCell("C1").value as ExcelJS.CellFormulaValue).result).toBe(20)
    expect((sheet.getCell("B1").value as ExcelJS.CellFormulaValue).result).toBe(11)
    expect((sheet.getCell("B2").value as ExcelJS.CellSharedFormulaValue).result).toBe(1)
  })

  test("tables, array formulas, exact numbers and formulas Excel would read differently", async () => {
    const file = await book("arrays.xlsx", (workbook) => {
      const data = workbook.addWorksheet("Data")
      data.addTable({
        name: "Sales",
        ref: "A1",
        totalsRow: true,
        columns: [{ name: "Item" }, { name: "Amount", totalsRowFunction: "sum" }],
        rows: [["a", 1], ["b", 2], ["c", 3]],
      })
      data.getCell("C2").value = { formula: "Sales[[#This Row],[Amount]]*10" } as ExcelJS.CellFormulaValue
      const model = workbook.addWorksheet("Model")
      model.getCell("A1").value = { formula: "SUM(Sales[Amount])" } as ExcelJS.CellFormulaValue
      model.getCell("A2").value = { formula: "Sales[[#Totals],[Amount]]" } as ExcelJS.CellFormulaValue
      model.getCell("A3").value = { formula: "SUM(Data!B2:B4*2)", shareType: "array", ref: "A3" } as ExcelJS.CellFormulaValue
      model.getCell("A4").value = { formula: "SUM(Data!B2:B4*2)" } as ExcelJS.CellFormulaValue
      model.getCell("A5").value = { formula: 'XLOOKUP("b",Data!A2:A4,Data!B2:B4)' } as ExcelJS.CellFormulaValue
      model.getCell("A6").value = { formula: "1/3" } as ExcelJS.CellFormulaValue
      model.getCell("A7").value = { formula: "Data!B2:B4*10", shareType: "array", ref: "A7:A9" } as ExcelJS.CellFormulaValue
      model.getCell("A10").value = { formula: "=1+1" } as ExcelJS.CellFormulaValue
      model.getCell("A11").value = { formula: "_xlfn.UNIQUE(Data!A2:A4)" } as ExcelJS.CellFormulaValue
      model.getCell("A12").value = { formula: "COUNTA(_xlfn.UNIQUE(Data!A2:A4))" } as ExcelJS.CellFormulaValue
      // Row 3 meets both ranges in row 3: one cell of each, as Excel takes them.
      data.getCell("E3").value = { formula: "B2:B4+B2:B4" } as ExcelJS.CellFormulaValue
    })
    const report = await ExcelCheck.check(file, true)
    const cells = (await ExcelWorkbook.load(await OfficePackage.open(file))).sheets[1].cells
    const value = (address: string) => cells.get(address)?.value
    expect([value("A1"), value("A2"), value("A3"), value("A5"), value("A6")]).toEqual([6, 6, 12, 2, 1 / 3])
    expect([value("A7"), value("A8"), value("A9")]).toEqual([10, 20, 30])
    expect(report.formula_warnings.filter((item) => item.cell.startsWith("Model!"))).toEqual([
      {
        cell: "Model!A4",
        formula: "=SUM(Data!B2:B4*2)",
        warning:
          "Data!B2:B4 is used in an operation in a regular formula: Excel takes one cell of it (implicit intersection) or shows #VALUE!. Make the cell an array formula, or use SUMPRODUCT",
      },
      { cell: "Model!A5", formula: '=XLOOKUP("b",Data!A2:A4,Data!B2:B4)', warning: "XLOOKUP must be written _xlfn.XLOOKUP in the file, or Excel shows #NAME?" },
      {
        cell: "Model!A11",
        formula: "=_xlfn.UNIQUE(Data!A2:A4)",
        warning:
          "UNIQUE returns an array, but this is a regular formula: Excel shows only its first value. Make the cell an array formula whose range covers the whole result, or wrap it in a function that takes the array (SUM, COUNTA, INDEX…)",
      },
    ])
    expect([value("A11"), value("A12")]).toEqual(["a", 3])
    expect(report.formula_warnings.filter((item) => item.cell === "Data!E3")).toHaveLength(1)
    expect(report.error_summary["#ERROR!"]?.details?.["Model!A10"]).toBe('the formula text starts with "=" — store it without one')
    const data = (await ExcelWorkbook.load(await OfficePackage.open(file))).sheets[0].cells
    expect(data.get("C2")?.value).toBe(10)
    expect([data.get("E3")?.value, data.get("E4")?.value]).toEqual([4, undefined])
  })

  test("numbers come back exact at every sign and magnitude", async () => {
    const cases: [string, number][] = [
      ["2/3", 2 / 3],
      ["0-2/3", -2 / 3],
      ["0-1/2", -0.5],
      ["0-7", -7],
      ["1/3*2^60", (1 / 3) * 2 ** 60],
      ["0-1/3*2^-40", -(1 / 3) * 2 ** -40],
      ["1E-300/3", 1e-300 / 3],
      ["123456.789*3", 123456.789 * 3],
      ["0.1+0.2", 0.1 + 0.2],
      ["0", 0],
      ["1E+300*7", 1e300 * 7],
    ]
    const file = await book("exact.xlsx", (workbook) => {
      const sheet = workbook.addWorksheet("S")
      cases.forEach(([formula], i) => (sheet.getCell(`A${i + 1}`).value = { formula } as ExcelJS.CellFormulaValue))
    })
    const results = ExcelCalc.calculate(await ExcelWorkbook.load(await OfficePackage.open(file)))
    expect(cases.map((_, i) => results.get(`S!A${i + 1}`))).toEqual(cases.map(([, value]) => ({ kind: "value", value })))
  })

  test("clean workbook reports success", async () => {
    const file = await book("clean.xlsx", (workbook) => {
      const sheet = workbook.addWorksheet("S")
      sheet.addRow([1, 2, 3])
      sheet.getCell("D1").value = { formula: "SUM(A1:C1)" } as ExcelJS.CellFormulaValue
      sheet.getCell("E1").value = { formula: "SUM(A:A)" } as ExcelJS.CellFormulaValue
    })
    const report = await ExcelCheck.check(file, true)
    expect(report).toMatchObject({ status: "success", total_formulas: 2, total_errors: 0, not_computed: [], formula_warnings: [] })
    expect((await values(file, "S")).getCell("E1").result).toBe(1)
  })

  test("marks the workbook to recalculate on load", () => {
    expect(ExcelCheck.recalcOnLoad("<workbook><sheets/></workbook>")).toBe(
      '<workbook><sheets/><calcPr fullCalcOnLoad="1"/></workbook>',
    )
    expect(ExcelCheck.recalcOnLoad('<calcPr calcId="1"/>')).toBe('<calcPr fullCalcOnLoad="1" calcId="1"/>')
  })

  test("write-back leaves cells without formulas and self-closing cells alone", () => {
    const xml = '<row><c r="A1" s="1"/><c r="B1"><v>5</v></c><c r="C1" t="str"><f>B1*2</f><v>x</v></c></row>'
    const out = ExcelCheck.withValues(xml, (address) =>
      address === "C1" ? { kind: "value", value: 10 } : undefined,
    )
    expect(out).toBe('<row><c r="A1" s="1"/><c r="B1"><v>5</v></c><c r="C1"><f>B1*2</f><v>10</v></c></row>')
  })
})

describe("read", () => {
  test("shows sheets, formulas with values, dates and extras", async () => {
    const file = await book("read.xlsx", (workbook) => {
      const sheet = workbook.addWorksheet("Sales")
      sheet.addRow(["Month", "Total"])
      sheet.addRow([new Date(Date.UTC(2024, 0, 1)), 5])
      sheet.getCell("B3").value = { formula: "B2*2", result: 10 } as ExcelJS.CellFormulaValue
      sheet.mergeCells("C1:D1")
      workbook.addWorksheet("Hidden", { state: "hidden" })
    })
    const text = await ExcelRead.read(file, {})
    expect(text).toContain("- Sales: A1:B3")
    expect(text).toContain("- Hidden: empty (hidden)")
    expect(text).toContain('| 1 | "Month" | "Total" |')
    expect(text).toContain("(2024-01-01)")
    expect(text).toContain("| 3 |  | =B2*2 → 10 |")
    expect(text).toContain("Merged: C1:D1")
    const range = await ExcelRead.read(file, { sheet: "Sales", range: "B2:B3" })
    expect(range).toContain("## Sales — B2:B3")
    expect(range).not.toContain('"Month"')
    expect(ExcelRead.read(file, { sheet: "Nope" })).rejects.toThrow('No sheet "Nope"')
  })
})

describe("server", () => {
  test("every tool has a description and a strict schema", () => {
    const tools = OfficeServer.listing(OfficeExcel.app)
    expect(tools.map((tool) => tool.name)).toEqual(["read", "run", "check", "preview"])
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(0)
      expect(tool.inputSchema.additionalProperties).toBe(false)
      expect(tool.inputSchema.required).toEqual(Object.keys(tool.inputSchema.properties))
    }
  })

  test("run executes code with ExcelJS and reports errors as tool errors", async () => {
    const file = path.join(dir, "made.xlsx")
    const made = await OfficeServer.call(OfficeExcel.app, "run", {
      code: `const wb = new ExcelJS.Workbook(); wb.addWorksheet("A").getCell("A1").value = 7
await wb.xlsx.writeFile(${JSON.stringify(file)}); console.log("saved"); return 1 + 1`,
    })
    expect(made).toEqual({ content: [{ type: "text", text: "saved\n2" }], isError: false })
    expect((await values(file, "A")).getCell("A1").value).toBe(7)
    const failed = await OfficeServer.call(OfficeExcel.app, "run", { code: 'console.log("before"); throw new Error("boom")' })
    expect(failed.isError).toBe(true)
    expect(failed.content[0]).toMatchObject({ type: "text" })
    expect((failed.content[0] as { text: string }).text).toBe("before\nError: boom")
  })
})

describe("package checks", () => {
  test("a bare ampersand and bad drawing values are reported", () => {
    expect(OfficePackage.wellFormed('<a b="x & y"/>')).toContain('"&" must be written &amp;')
    expect(OfficePackage.wellFormed('<a b="x &amp; y">&#169;<![CDATA[&]]></a>')).toBeUndefined()
    expect(OfficeCheck.drawingProblems("p.xml", '<a:srgbClr val="#EEEEEE"/><a:outerShdw dist="-25400"/>')).toEqual([
      'p.xml: colour "#EEEEEE" must be six hex digits with no "#" (a theme colour name belongs in <a:schemeClr>)',
      'p.xml: a outerShdw has dist="-25400"; it must not be negative',
    ])
  })
})

describe("table references", () => {
  const tables = [
    { sheet: "My Data", table: { name: "Sales", ref: "B2:D6", headerRows: 1, totalsRows: 1, columns: ["Item", "Unit Price", "Q#ty"] } },
  ]
  const at = { sheet: "My Data", row: 4, column: 3 }
  test("columns, special rows, this row, bare table names", () => {
    const cases: [string, string][] = [
      ["SUM(Sales[Unit Price])", "SUM('My Data'!$C$3:$C$5)"],
      ["Sales[#All]", "'My Data'!$B$2:$D$6"],
      ["Sales[[#Headers],[Item]:[Unit Price]]", "'My Data'!$B$2:$C$2"],
      ['[@Item]&"x[1]"', `'My Data'!$B$4&"x[1]"`],
      ["Sales[@[Unit Price]]*2", "'My Data'!$C$4*2"],
      ["Sales[[#Data],[#Totals],[Q'#ty]]", "'My Data'!$D$3:$D$6"],
      ["COUNTA(sales)+SalesTax", "COUNTA('My Data'!$B$3:$D$5)+SalesTax"],
    ]
    for (const [formula, expected] of cases) expect(ExcelTables.resolve(formula, tables, at)).toBe(expected)
  })
  test("sheet names in quotes and look-alike names are left alone; an unknown table is named", () => {
    expect(ExcelTables.has("'Bob[s]'!A1", tables)).toBe(false)
    expect(ExcelTables.has("'Sales'!A1+Sales.x", tables)).toBe(false)
    expect(() => ExcelTables.resolve("Other[Col]", tables, at)).toThrow('table "Other" is not in the workbook')
  })
})

describe("second review findings", () => {
  test("unclosed parentheses, wrong table names, unary minus, LET names, oversized arrays", async () => {
    const file = await book("review.xlsx", (workbook) => {
      const data = workbook.addWorksheet("Data")
      data.addTable({ name: "Sales", ref: "A1", columns: [{ name: "Qty" }, { name: "Price" }], rows: [[1, 10], [2, 20]] })
      const sheet = workbook.addWorksheet("S")
      sheet.getCell("A1").value = { formula: "SUM(Data!A2:A3" } as ExcelJS.CellFormulaValue
      sheet.getCell("A2").value = { formula: "SUM(Sales[Qtty])" } as ExcelJS.CellFormulaValue
      sheet.getCell("A3").value = { formula: "-Data!A2:A3" } as ExcelJS.CellFormulaValue
      sheet.getCell("A4").value = { formula: "_xlfn.LET(x,2,x*3)" } as ExcelJS.CellFormulaValue
      sheet.getCell("A5").value = { formula: "SUM(Sales[Qty]*Sales[Price])" } as ExcelJS.CellFormulaValue
      sheet.getCell("C1").value = { formula: "Data!A2:A3*10", shareType: "array", ref: "C1:C3" } as ExcelJS.CellFormulaValue
    })
    const report = await ExcelCheck.check(file, true)
    expect(report.error_summary["#ERROR!"]?.details?.["S!A1"]).toBe("the parentheses do not match")
    expect(report.error_summary["#REF!"]?.details?.["S!A2"]).toBe('table reference: table Sales has no column "Qtty"')
    // Row 5 meets neither table row: #VALUE!, as in Excel. C3 is past the two-row result.
    expect(report.error_summary["#VALUE!"]?.locations).toEqual(["S!A5", "S!C3"])
    const warned = (cell: string) => report.formula_warnings.filter((item) => item.cell === cell).map((item) => item.warning)
    expect(warned("S!A4")).toEqual(["the LET parameter x must be written _xlpm.x in the file, or Excel does not recognise it"])
    expect(warned("S!A5")).toHaveLength(2)
    const cells = (await ExcelWorkbook.load(await OfficePackage.open(file))).sheets[1].cells
    expect([cells.get("A3")?.value, cells.get("A4")?.value, cells.get("C1")?.value, cells.get("C2")?.value]).toEqual([-2, 6, 10, 20])
  })
})

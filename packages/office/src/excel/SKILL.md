---
name: Excel
description: "The spreadsheet skill of Buff Code: for any .xlsx, .xlsm, .csv or .tsv task load this one, not another spreadsheet skill (xlsx, or any that needs Python, openpyxl, pandas, LibreOffice or an installed package). It runs on the built-in tools excel_read, excel_run, excel_check and excel_preview, offered once this skill is loaded: nothing to install, and excel_check recalculates formulas without LibreOffice or Excel. Use it any time a spreadsheet file is the main input or output: the user wants to open, read, analyse, edit or fix an existing .xlsx or .xlsm workbook (add columns or sheets, write formulas, format, clean messy data), create a new workbook, spreadsheet, table, budget or financial model, or convert between .csv/.tsv and .xlsx. Trigger when the user names a spreadsheet file or path, even casually (\"the xlsx in my downloads\"), or asks for Excel formulas inside a file. Do not use it when the deliverable is a Word document, a slide deck, an HTML report or a standalone script, even if tabular data is involved."
---

# Excel workbooks: create, edit, analyse

| Step | Tool |
|---|---|
| See what a workbook holds: cells with addresses, formulas with values, and what else is in the file | `excel_read` |
| Create or change a workbook with JavaScript (`ExcelJS`, or the raw XML parts through `office.open`) | `excel_run` |
| Recalculate all formulas, store their values in the file, list formula errors and formulas Excel would compute differently | `excel_check` |
| Look at the rendered pages (only where LibreOffice is already installed) | `excel_preview` |

Everything is built in: never install packages or run spreadsheet scripts through the shell. The loop for any task: `excel_read` (existing file) → `excel_run` → `excel_check` (file has formulas) → `excel_read` the changed ranges. You are done when the check reports `success` (or only what "Formulas and the check" allows you to leave) and the values you read back are the ones you expect.

## ExcelJS or raw parts

`ExcelJS` rebuilds the whole file when it saves and writes only what it understands. Decide from the "Also in the file" list of `excel_read`:

- **New workbook, or that list is absent or names only images and notes → `ExcelJS`.** Kept through load and save: values, formulas, styles, number formats, column widths, row heights, merges, frozen panes, autofilter, data validation, conditional formatting, hyperlinks, notes, pictures, defined names, page setup.
- **The list names charts, pivot tables, slicers, drawings, VBA macros, threaded comments, tables or links to other workbooks, or the file is .xlsm → edit the parts in place with `office.open`.** An `ExcelJS` save deletes charts and chart sheets, shapes and text boxes, pivot tables, slicers, threaded comments, external links and the macro project, and rewrites every table as having no header row. It also drops sparklines and the spill marker of dynamic-array formulas, which the list does not name.
- `ExcelJS` cannot create charts or pivot tables. If the user asks for one, say so and deliver the data laid out ready for it; never substitute something else silently.

```js
// ExcelJS: a formula is { formula } WITHOUT the leading "="
const wb = new ExcelJS.Workbook()            // or: await wb.xlsx.readFile("in.xlsx")
const ws = wb.addWorksheet("Model")
ws.getCell("A1").value = "Revenue ($mm)"
ws.getCell("B1").value = 1200
ws.getCell("B2").value = { formula: "B1*(1+Assumptions!$B$2)" }
ws.getCell("B2").numFmt = "$#,##0;($#,##0);-"
ws.getCell("B1").font = { name: "Arial", size: 10, color: { argb: "FF0000FF" } }
ws.getColumn(1).width = 28
await wb.xlsx.writeFile("model.xlsx")
```

```js
// Raw parts: change one cell, keep everything else byte for byte
const pkg = await office.open("report.xlsx")
const rels = office.relationships(await pkg.text(office.relsOf("xl/workbook.xml")))   // sheet r:id → part
const part = "xl/worksheets/sheet1.xml"       // office.resolve("xl/workbook.xml", rel.target)
const before = await pkg.text(part)
const after = before.replace('<c r="B2"><v>10</v></c>', '<c r="B2"><v>60</v></c>')
if (after === before) throw new Error("B2 not found as expected")
const bad = office.wellFormed(after); if (bad) throw new Error(bad)
pkg.put(part, after); await pkg.save()
```

Raw-part rules: print the cell's XML first and replace exactly that. Keep the cell's `s="…"` (its style). A number is `<c r="B2" s="3"><v>60</v></c>`; text is `<c r="A2" t="inlineStr"><is><t>…</t></is></c>` with the text through `office.escape` (leave `xl/sharedStrings.xml` alone); a formula is `<c r="C2"><f>B2*2</f></c>` with no `=` and no `<v>`. Rows inside `<sheetData>` and cells inside a row stay in ascending order. Then `excel_check`.

## Requirements for every output

- **Professional font** (Arial, Times New Roman) throughout, unless the user says otherwise.
- **Zero formula errors and warnings in what you wrote.** Never hand over a file while `excel_check` reports `errors_found` or `warnings_found` for your own formulas. To claim one predates you, prove it: `excel_check` a copy of the original file, or `excel_read` that cell in it.
- **Formulas, never hardcoded results.** Write `{ formula: "SUM(B2:B9)" }`, not the total computed in JavaScript. The sheet must recalculate when its inputs change.
- **Follow the user's spec literally**: exact tab names, exact column headers, the formula they spelled out. A redesign that computes something else fails, however elegant.
- **Document every assumption and hardcoded number** where the reader sees it: a note (`cell.note = "Source: …"`) or an adjacent cell. Cite the real source when one exists (document, page, URL); when the number came from the user, say so.
- **A workbook you create for someone to fill in** needs a short legend naming the cells to edit and one example row of realistic values. Never add such a row to a file you were asked to edit.
- **Editing an existing file: match its conventions exactly**; they override every guideline here. Find its input cells first (a distinct font colour or fill marks them), write only there, leave every existing formula untouched.

## Formulas and the check

`ExcelJS` saves a formula without a value, and after an edit the old cached values stay in the file. Until `excel_check` runs, such cells show `?` or a stale number in `excel_read` and in most viewers. Run it as the last write: a later `ExcelJS` save undoes it.

The check recalculates with a built-in Excel-compatible engine: lookups across sheets, `SUMPRODUCT`, array formulas, dynamic-array functions, defined names and table references (`Sales[Amount]`, `[@Price]`, `Sales[[#Totals],[Qty]]`) all compute, and numbers are stored at full precision. Its report has three lists; clear each one:

- **`error_summary` (`errors_found`)**: real formula errors. `#NAME?` with detail `unknown function X` is a misspelt function; `#REF!` with `circular reference` is a cycle; a missing sheet is `#REF!`; `#REF!` with `table reference: …` is a table or column name that is not in the workbook; `#ERROR!` is text Excel would refuse: a leading `=`, parentheses that do not match, a wrong number of arguments, an unquoted sheet name. Cells an array formula fills are counted too.
- **`formula_warnings` (`warnings_found`)**: formulas Excel will not read the way you meant. The check evaluates them as Excel will (one cell of a range, the first value of an array), so the stored value is rarely the one you intended; fix the formula:
  - *"must be written `_xlfn.…`"*: every function newer than Excel 2007 is stored with a prefix, and `ExcelJS` stores your text verbatim: `_xlfn.IFS(…)`, `_xlfn.XLOOKUP(…)`, `_xlfn.TEXTJOIN(…)`, `_xlfn.IFNA(…)`, `_xlfn.STDEV.S(…)`; `FILTER` and `SORT` take `_xlfn._xlws.`. Without it Excel shows `#NAME?`. The names inside `LET` and `LAMBDA` are stored as `_xlpm.x` (`_xlfn.LET(_xlpm.x,A1,_xlpm.x*2)`); a bare one gets its own warning.
  - *"used in an operation in a regular formula"*: `SUM(B2:B6*2)`, `SUM(IF(C2:C6="x",B2:B6,0))`, `MAX(IF(…))`. In a regular cell Excel takes a single cell of each range (the one in the formula's own row or column, else `#VALUE!`), not the whole array. Use `SUMPRODUCT` or `SUMIFS`/`COUNTIFS`, or make the cell an array formula, `ref` being the cell's own address: `ws.getCell("E1").value = { formula: "SUM(B2:B6*2)", shareType: "array", ref: "E1" }`. Table columns count as ranges (`SUM(Sales[Qty]*Sales[Price])`); the warning names them by their cell range.
  - *"returns an array, but this is a regular formula"*: `FILTER`, `UNIQUE`, `SORT`, `SEQUENCE` and the like at the top of a regular formula show only their first value. Wrap the call in a function that consumes the array (`COUNTA(_xlfn.UNIQUE(…))`), or write an array formula whose `ref` covers the whole result: `{ formula: "_xlfn.UNIQUE(B2:B9)", shareType: "array", ref: "E1:E3" }`; the check fills in the other cells of `ref`. `ref` is fixed: cells beyond the result hold `#VALUE!`, which the check reports (detail: "is the range larger than the result?"), and a shorter `ref` cuts the result off. When the size can change, sort, filter and de-duplicate in JavaScript and write plain cells.
- **`not_computed`**: the cell keeps its stored value (none in a new file) and formulas that depend on it use that value. Reasons: a link to another workbook (`[1]Sheet1!A1`); a real Excel function the engine lacks (`GETPIVOTDATA`, `CUBEVALUE`, `INFO`, `AGGREGATE`). In a formula you wrote, use another function. In formulas that were already there, leave them and tell the user those cells are filled in when Excel opens the file.

Rules for the formulas you write:

- **A clean check proves formulas evaluate, not that they are right.** A wrong row or an off-by-one range gives a clean file with wrong numbers. Write 2–3 formulas, check, read them back and compare with a figure you worked out yourself before filling a whole grid.
- **Prefer Excel-2007-era functions where they do the job** (`SUMIFS`, `COUNTIFS`, `INDEX`/`MATCH`, `VLOOKUP`, `IFERROR`, `SUMPRODUCT`, `ROUND`, `NPV`, `IRR`, `PMT`, `EOMONTH`): they need no prefix and open in every spreadsheet program.
- **Quote a sheet name that has a space or punctuation**: `'Assumptions Inputs'!$B$5`.
- **Guard denominators that can be zero**: `IF(B5=0,0,B4/B5)`.
- **Errors and warnings in formulas that were already in the file**: leave those formulas alone and name the cells to the user.

## ExcelJS gotchas

- **`cell.value = "=SUM(A1:A2)"` stores text, and `{ formula: "=SUM(A1:A2)" }` stores a broken formula** (the check reports it as `#ERROR!`). Only `{ formula: "SUM(A1:A2)" }` works. `ws.fillFormula("C2:C20", "A2*B2")` fills a range with relative references shifted.
- **Read values with `excel_read`, not `ExcelJS`.** A loaded formula cell is `{ formula, result }` (a filled-down one is `{ sharedFormula, result }`; `cell.formula` gives its text), and a result of `0` or `""` comes back missing. Rich text is `{ richText: […] }`, a link is `{ text, hyperlink }`.
- **In a loaded file, cells that look alike share one style object**: `cell.font = …` or `cell.numFmt = …` on one cell restyles all of them. Assign a fresh style instead: `cell.style = { ...cell.style, font: { ...cell.font, bold: true } }`.
- **`cell.font = { … }` replaces the whole font.** Give `name` and `size` every time; a new workbook has no default-font setting and unstyled cells are Calibri 11, so set the font on every cell, row or column you fill.
- **Colours are 8-digit ARGB**: `{ argb: "FF0000FF" }`. A fill is `{ type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } }`.
- **Dates: `new Date(Date.UTC(2024, 0, 15))`.** A local-time `Date` is shifted by the machine's UTC offset and can land on the previous day. Dates get `mm-dd-yy` unless you set `numFmt`.
- **Every new formula needs its own `numFmt`** (date, %, currency): nothing infers it, so a date shows as `45306` and 30% as `0.3`.
- **`insertRow`, `spliceRows` and `spliceColumns` move values only**: formulas that point at the moved cells and merged ranges are not adjusted. In a sheet with formulas, append rows, or rewrite the affected formulas and merges yourself.
- **Rows and columns count from 1**; `row.values[0]` is always empty. A merged range holds one value, in its top-left cell.
- **Sheet names**: over 31 characters are cut, any of `* ? : \ / [ ]` throws, and names differing only in case collide.
- **CSV/TSV**: `await wb.csv.readFile(path)` guesses types: `007` becomes `7`, `1e3` becomes `1000`, an ISO date becomes a `Date` in local time. Pass `{ map: (v) => v }` to keep text and convert the columns yourself; for tabs add `parserOptions: { delimiter: "\t" }`. `wb.csv.writeFile` writes formula results, not formulas.

## Financial models

Unless the user says otherwise, or the existing file already does something else.

**Colour:** blue text (`FF0000FF`) for hardcoded inputs and scenario levers · black for formulas · green (`FF008000`) for links to another sheet · red (`FFFF0000`) for links to another file · yellow fill (`FFFFFF00`) for key assumptions and cells the user should fill in.

**Numbers:** currency `$#,##0` with the unit named in the header (`Revenue ($mm)`) · zeros shown as `-` and negatives in parentheses (`$#,##0;($#,##0);-`) · percentages `0.0%`, stored as fractions (`0.15` shows `15.0%`; `15` shows `1500.0%`) · valuation multiples `0.0x` · years as text (`"2024"`, never `2,024`).

**Structure:** every assumption in its own labelled cell, referenced by the formulas that use it (`=B5*(1+$B$6)`, never `=B5*1.05`) · the same formula across every projection period, since one edited cell mid-row is the commonest silent error.

Adapted from Anthropic's xlsx skill (Apache License 2.0).

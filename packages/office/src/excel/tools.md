## read
Show an Excel workbook (.xlsx, .xlsm) as text, exactly as stored in the file: the sheet list with used ranges and hidden state, defined names, a list of what the file holds beyond cells (charts, pivot tables, slicers, drawings, images, VBA macros, comments, tables, links to other workbooks), then each sheet as a grid with column letters and row numbers.

Call it:
- before you edit or answer a question about an existing workbook — plan edits from its cell addresses, and use its "Also in the file" list to choose how to save (see the Excel skill);
- after `excel_check`, on the ranges you changed, to confirm the recalculated values;
- after `excel_run` wrote a file, to confirm what landed in it.

This, not the generic `read` file tool: a workbook is a binary ZIP that `read` cannot show. Plain-text .csv/.tsv go to `read`, not here. A legacy .xls is refused ("not an Office Open XML file"): ask the user to save it as .xlsx.

Parameters: `path` (relative to the project folder or absolute); `sheet` — a sheet name, or null for every sheet; `range` — `B2:D9`, whole columns `B:C`, whole rows `3:5`, or null for the used range. On a large workbook call once with a small range to get the sheet list, then read the sheet and range you need.

Reading the grid: a formula cell is `=FORMULA → cached value`; `?` means the file has no cached value yet (run `excel_check`); `{array}` marks an array formula; the cells it fills besides its own show plain values. Text is in double quotes, so `"2024"` is text and `2024` is a number. A date is `serial (ISO date)`. Empty rows are skipped. Merged ranges are listed under the grid; the value sits in the top-left cell. Cached values are what the file last stored — after an edit they are stale until `excel_check` runs.

## run
Run JavaScript that creates or changes a workbook. Your code is the body of an async function (use `await` and `return` directly). Already in scope, nothing to install or import:
- `ExcelJS` (4.4.0) — build a workbook, or load, change and save one;
- `office` — `await office.open(path)` gives the file as its XML parts: `parts()`, `has(part)`, `text(part)`, `bytes(part)`, `put(part, content)`, `remove(part)`, `save(target?)` (overwrites the source when no target is given). Helpers: `office.relationships(xml)`, `office.relsOf(part)`, `office.resolve(fromPart, target)`, `office.attribute(tag, name)`, `office.escape(text)`, `office.unescape(text)`, `office.wellFormed(xml)` (undefined when the XML parses, else the error), `office.fs` (node:fs/promises), `office.path`;
- `JSZip`, `console`.

Call it the moment you need to write a spreadsheet file: create a workbook, change cells, formulas or formatting, convert .csv/.tsv to .xlsx or back, or inspect something `excel_read` does not show (styles, a raw XML part). Choose between `ExcelJS` and `office.open` as the Excel skill says: `ExcelJS` drops charts, pivot tables, macros and more when it saves a file it loaded.

This, not a script run through the shell: the shell has no spreadsheet libraries and none may be installed. `require` and imports of other packages do not exist here; Node built-ins load with `await import("node:os")`.

Parameter: `code`. Relative paths resolve in the project folder. The result is everything printed with `console.log` (warnings a library prints included) plus the returned value; a thrown error comes back as a tool error, `TypeError: message`, after the output printed before it. Print what you wrote (file path, cell addresses) so the result proves the work; throw when a replacement you expected did not match.

After the file is saved: `excel_check` if it holds formulas, then `excel_read`.

## check
Recalculate every formula in a workbook (.xlsx, .xlsm) with the built-in Excel-compatible engine, report formula errors, and report formulas that compute here but will show something else in Excel. It writes the recalculated values into the file itself — into formula cells and the cells an array formula fills; nothing else is touched — and marks the workbook to recalculate when Excel opens it. Needs neither Excel nor LibreOffice.

Call it after every save that added or changed a formula or a cell that formulas depend on, as the last write to the file (a later `ExcelJS` save leaves stale values and removes the recalculate mark), and before you tell the user the file is ready. Also call it on a copy of a file as you received it when you need to know which errors and warnings were there before your edit.

Parameter: `path`.

Returns JSON:
- `status` — `errors_found` when any formula evaluates to an error, else `warnings_found` when `formula_warnings` is not empty, else `success`;
- `total_formulas`, `total_errors`;
- `error_summary` — per error type (`#DIV/0!`, `#REF!`, `#NAME?`, `#VALUE!`, `#N/A`, `#NUM!`, `#ERROR!`): `count`, `locations` (`Sheet!A1`), and `details` for some cells: `#NAME?` — `unknown function X` (a misspelt function) or `unknown name`; `#REF!` — `circular reference`, or `table reference: …` (a table or column name that is not in the workbook); without a detail, a missing sheet or cell; `#ERROR!` — the formula text starts with `=`, the parentheses do not match, or it cannot be parsed (wrong number of arguments, unquoted sheet name with a space). Cells that an array formula fills are counted as well; an error there with detail `a cell in an array formula's range…` means its `ref` is larger than the result;
- `formula_warnings` — `{cell, formula, warning}` for formulas Excel will not read the way they look; the check evaluates them as Excel will, so the stored value is Excel's, not the intended one. Kinds: a function newer than Excel 2007 written without its `_xlfn.` prefix (`_xlfn._xlws.` for `FILTER` and `SORT`), which Excel shows as `#NAME?`; a `LET` or `LAMBDA` parameter written without `_xlpm.`; a range or table column used in an operation inside a regular formula (`SUM(A1:A5*2)`), where Excel takes one cell of the range or shows `#VALUE!` (a table column is named by its cell range in the warning); an array-returning function (`FILTER`, `UNIQUE`, `SEQUENCE`…) at the top of a regular formula, where Excel shows only the first value. Each warning text names the fix: add the prefix; use `SUMPRODUCT` or an aggregate wrapper, or make the cell an array formula (`ExcelJS`: `{ formula, shareType: "array", ref }`);
- `not_computed` — `{cell, formula, reason}` for formulas the engine does not evaluate: `link to another workbook`, or a real Excel function the engine lacks (`function GETPIVOTDATA`). They are not counted as errors: the cell keeps the value it had (none in a new file), formulas that depend on it are computed from that kept value, and Excel computes it on open;
- `engine`, `values_written`.

`NOW()` and `TODAY()` are computed in this machine's local time zone.

`errors_found` or `warnings_found`: fix the cells named and call again until `success`; leave formulas that were already in the file, and tell the user which cells they are. `success` proves the formulas evaluate, not that they are right — confirm the numbers with `excel_read`.

## preview
Render a workbook's pages as PNG images so you can see layout: column widths, clipped text, number formats, print areas, charts.

Call it after you changed how a sheet looks and the look matters to the request, or when the user asks how the file appears. Values and formulas are verified with `excel_check` and `excel_read`, not here.

It works only if LibreOffice is already installed on this machine. If the result says LibreOffice is not installed, there is no visual preview: do not retry and do not install anything; continue with `excel_read`. If LibreOffice is present but Poppler (`pdftoppm`) is not, the result is the path of a PDF written next to the workbook as `<name>.preview.pdf` instead of images.

Parameters: `path`; `pages` — a list of page numbers starting at 1, or null for all pages. A wide sheet prints across many pages; ask for the pages you need.

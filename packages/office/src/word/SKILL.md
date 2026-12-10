---
name: Word
description: "The Word skill of Buff Code: for any .docx or .dotx task load this one, not another document skill (docx, or any that needs Python, python-docx, pandoc, LibreOffice or an installed package). It runs on the built-in tools word_read, word_run, word_check and word_preview, offered once this skill is loaded: nothing to install, and tracked changes and comments are made and verified without Word or LibreOffice. Use it any time a Word document is the input or the output: the user wants to create a .docx (report, letter, memo, contract, proposal, resume, template), or to read, summarise, edit, fix or fill in an existing .docx or .dotx. Trigger on 'Word document', 'Word doc', '.docx', a path to such a file, and on tracked changes, redline, suggested edits, accept or reject changes, comments and replies to comments, find-and-replace in a document, headers, footers or a table of contents in a Word file. Do not use it for PDFs, spreadsheets, slide decks, Google Docs or plain Markdown and text files."
---

# Word documents: create, edit, redline, comment

| Step | Tool |
|---|---|
| See what a document holds: numbered paragraphs, tables, tracked changes, comments, headers and footers | `word_read` |
| Create a document (`docx`) or change one in place (`word.open`) with JavaScript | `word_run` |
| Verify the file: package integrity, change and comment markup, text changed without tracking | `word_check` |
| Look at the rendered pages (only where LibreOffice is already installed) | `word_preview` |

Everything is built in: never install packages or run document scripts through the shell. The loop for any task: `word_read` (existing file) → `word_run` → `word_check` → `word_read` the result. You are done when the check reports `ok` and the text you read back is the text you intended. Start writing code by your second or third step; a document is understood by reading it once, not by inspecting its XML.

## Which route

- **New document → `docx`.** It builds a file from scratch and cannot open an existing one.
- **Existing document → `word.open`.** It changes only what you touch; styles, numbering, images, headers and other people's tracked changes stay. Never rebuild an existing document with `docx` to "edit" it: its formatting is lost.
- **A template with `{{placeholders}}` → `docx.patchDocument`** (`{ outputType: "nodebuffer", data, patches: { name: { type: docx.PatchType.PARAGRAPH, children: [new docx.TextRun("Ann")] } }, keepOriginalStyles: true }`).
- **Legacy .doc** is refused by every tool ("not an Office Open XML file"): ask the user to save it as .docx.

## Creating with docx

```js
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, LevelFormat,
        Table, TableRow, TableCell, WidthType, ShadingType, Footer, PageNumber } = docx
const cell = (text, fill) => new TableCell({
  width: { size: 4680, type: WidthType.DXA },
  shading: fill ? { type: ShadingType.CLEAR, fill, color: "auto" } : undefined,
  children: [new Paragraph({ children: [new TextRun(text)] })],
})
const doc = new Document({
  styles: { default: {
    document: { run: { font: "Arial", size: 22 } },                       // half-points: 22 = 11 pt
    heading1: { run: { font: "Arial", size: 32, bold: true }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } },
  } },
  numbering: { config: [{ reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•",
    alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }] },
  sections: [{
    properties: { page: { size: { width: 12240, height: 15840 } } },      // US Letter; leave out for A4
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER,
      children: [new TextRun({ children: ["Page ", PageNumber.CURRENT] })] })] }) },
    children: [
      new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("Quarterly report")] }),
      new Paragraph({ children: [new TextRun("Revenue grew "), new TextRun({ text: "12%", bold: true }), new TextRun(".")] }),
      new Paragraph({ numbering: { reference: "bullets", level: 0 }, children: [new TextRun("First point")] }),
      new Table({ width: { size: 9360, type: WidthType.DXA }, columnWidths: [4680, 4680], rows: [
        new TableRow({ children: [cell("Region", "D9E2F3"), cell("Revenue", "D9E2F3")] }),
        new TableRow({ children: [cell("North"), cell("1,200")] }),
      ] }),
    ],
  }],
})
await office.fs.writeFile("report.docx", await Packer.toBuffer(doc))
```

You know the API; these are the traps. `word_check` passes every one of them, so read the list before you write.

- **Units**: page, margins, indents and table widths are in DXA (1440 = 1 inch); font `size` is in half-points; spacing `before`/`after` in twentieths of a point.
- **Page size defaults to A4** with 1-inch margins. US Letter is `size: { width: 12240, height: 15840 }`. Landscape: give the portrait dimensions plus `orientation: docx.PageOrientation.LANDSCAPE`; the library swaps them.
- **Set the default font** in `styles.default.document.run`; without it the file names no font or size and Word falls back to its own.
- **Headings**: style every level you use (`title`, `heading1`, `heading2`, …) in `styles.default`, each with its own `font`, `size`, spacing `before` and `after`, and `keepNext`. The built-in heading styles carry only a size and a blue colour.
- **Never put `\n` in a `TextRun`**: it is stored as a raw newline that Word shows as a space. A new paragraph is a new `Paragraph`; a line break inside one is `new TextRun({ text: "…", break: 1 })`.
- **`PageBreak` goes inside a `Paragraph`**: `new Paragraph({ children: [new PageBreak()] })`. Placed directly among a section's children it produces invalid markup.
- **Lists**: never type `•` or `1.` into the text; use a `numbering` config (`LevelFormat.BULLET`, `LevelFormat.DECIMAL`) and `numbering: { reference, level }` on the paragraph. A separate `reference` restarts the numbers.
- **Tables need both widths**: `columnWidths` on the table and `width` on every cell, in `WidthType.DXA`, the columns summing to the table width (9360 fills US Letter with 1-inch margins, 9026 fills A4). Percentage widths break in some editors.
- **Table shading is `ShadingType.CLEAR`** with `fill`; `SOLID` paints the cell black.
- **Images**: `new ImageRun({ type: "png", data: await office.fs.readFile(path), transformation: { width, height }, altText: { title, description, name } })`; sizes in pixels.
- **Table of contents**: `new TableOfContents("Contents", { hyperlink: true, headingStyleRange: "1-3" })` lists only paragraphs with `HeadingLevel.*` (a custom style needs `paragraph: { outlineLevel }`). Page numbers are filled in by Word when the file is opened; add `features: { updateFields: true }` to the `Document` so it offers to.
- **A horizontal rule is a paragraph bottom border**, not a table. **Text at the right edge of the same line** (a date, a dot leader) is a `PositionalTab` inside the `TextRun`, not padding with spaces or dots.

## Editing an existing document

```js
const doc = await word.open("contract.docx")
const n = doc.replace("thirty (30) days", "forty-five (45) days")
if (n !== 1) throw new Error(`expected 1 replacement, made ${n}`)   // nothing is written before save
console.log(n, await doc.save("contract-edited.docx"))
```

- **Copy `find` from `word_read` exactly.** Documents hold curly quotes (“ ” ’), non-breaking spaces and long dashes; a straight quote does not match a curly one. Text that Word split into many runs is found all the same.
- **`replace` changes every occurrence in the body.** Make `find` long enough to hit only the places you mean, compare the returned count with the one you expect, and throw before `save` when it differs.
- **Only the words that differ are touched.** Whole words shared by the start and by the end of `find` and the replacement stay as they are, formatting included: `replace("within 30 days", "within 14 days")` rewrites just `30`. So pass a whole phrase for a unique match. A difference inside one word replaces that word (`30days` → `45days`). A word only added or only dropped takes one neighbouring word with it (`Add words here` → `Add more words here` rewrites `words` as `more words`).
- **The new text takes the formatting of the first character actually replaced** (a bold `30` gives a bold `14`). For text that needs its own formatting, build the runs through the DOM.
- **A tab is `\t` and a line break inside a paragraph is `\n`**, in `doc.paragraphs()` text, in `find` and in the replacement (where they are written as a real tab and line break).
- **Two errors for text you can see.** *"crosses a tracked change, field, hyperlink or picture"*: the phrase is in the paragraph but not in plain runs; shorten `find` to the part outside the change or link, or edit the paragraph's DOM (`doc.paragraph(n)`). *"was not found in the document body"*: it spans two paragraphs, differs by a character (quotes, spaces), or sits in a header, footer or footnote. Those parts are edited as XML: `doc.pkg.text("word/header1.xml")` → change → `doc.pkg.put(...)` → `doc.save()`; header and footer part names are in the `word_read` output, footnotes are `word/footnotes.xml`, and new text goes through `office.escape`.
- **`¶N` of `word_read` is the index** for `doc.paragraph(N)` and `doc.paragraphs()[N]`, in tables and after a table of contents too. Indexes shift when you add or remove a paragraph: take them again from `doc.paragraphs()`.
- **Keep what is there**: clone a neighbouring paragraph or run to add a similar one (it carries the style, numbering and font), never retype a document to change part of it, and leave the XML of untouched paragraphs alone.

## Tracked changes (redlining)

Track your edits when the user asks for a redline, suggestions or a review, when the file already carries tracked changes, or when it is another party's draft (a contract under negotiation). Otherwise edit directly.

```js
const author = "Reviewer"
const doc = await word.open("contract.docx")
await doc.comment("thirty (30) days", "Our standard term is 45 days.", { author })   // comments first
doc.replace("thirty (30) days", "forty-five (45) days", { author })
await doc.save("contract-redline.docx")                                              // never over the original
```

Then `word_check` with `path: "contract-redline.docx"`, `original: "contract.docx"`, `author: "Reviewer"`: `untracked_changes` must be empty. Each entry is a paragraph whose text differs once your tracked changes are set aside: `original` and `now` texts, `original: null` for a paragraph added without tracking, `now: null` for one removed. An edit made without tracking is invisible to the reader, who then accepts text they never saw change.

- **One author name for the whole job**: the one the user gave, otherwise a neutral one such as `Reviewer`, and tell the user which. It must differ from every name on the "Tracked changes by" line of `word_read`, so that the reader and the check can tell your changes from theirs.
- **Save under a new name.** The original is the evidence for the check and the user's fallback.
- **The redline marks only what changes.** `replace("due within thirty (30) days of invoice", "due within forty-five (45) days of invoice", { author })` tracks `{-thirty (30)-}{+forty-five (45)+}` and nothing else, so make `find` as long as a unique match needs. Words between two changed words are struck and retyped with them: for two separate edits in one sentence call `replace` twice.
- **Leave other authors' changes as they are.** To remove text another author inserted, put your `<w:del>` inside their `<w:ins>`; do not delete their markup. Accept or reject theirs only when asked: `doc.acceptAll("Name")`, `doc.rejectAll("Name")`, or without a name for everyone. `acceptAll()` followed by `save` gives a clean copy.
- **Comment before you replace.** A comment cannot be anchored to text inside a tracked change, so place it first (as above) or anchor it to unchanged words next to the change.
- **Change ids must be unique.** `replace` takes the highest id in the document plus one each time, hand-made marks included; a mark you make by hand does the same, as `mark` below does. `word_check` reports a duplicate id.

By hand, a tracked change is `<w:ins>` or `<w:del>` around whole runs (split a run first when only part of it changes), each with `w:id`, `w:author`, `w:date`; inside `<w:del>` the text element is `<w:delText>`, not `<w:t>`. Whole paragraphs need the paragraph mark tracked too, otherwise accepting leaves an empty paragraph (a stray empty bullet in a list):

```js
const x = word.xml, d = doc.document, date = new Date().toISOString().replace(/\.\d+Z$/, "Z")
const highest = () => Math.max(0, ...["ins", "del"].flatMap((name) => x.descendants(d, name)).map((e) => Number(x.wAttr(e, "id")) || 0))
let id = 0
const mark = (name) => x.wElement(d, name, { id: String((id = Math.max(id, highest()) + 1)), author, date })
const markParagraph = (p, name) => {                       // tracks the paragraph mark itself
  let pPr = x.child(p, "pPr")
  if (!pPr) p.insertBefore((pPr = x.wElement(d, "pPr")), p.firstChild)
  let rPr = x.child(pPr, "rPr")
  if (!rPr) pPr.insertBefore((rPr = x.wElement(d, "rPr")), x.child(pPr, "sectPr") ?? x.child(pPr, "pPrChange") ?? null)
  rPr.insertBefore(mark(name), rPr.firstChild)             // the mark comes first inside w:rPr
}

// delete paragraph 4: its text as a tracked deletion, then its paragraph mark
doc.replace(doc.paragraphs()[4].text, "", { author })
markParagraph(doc.paragraph(4), "del")

// insert a new paragraph before paragraph 5, formatted like it
const next = doc.paragraph(5), p = x.wElement(d, "p")
const pPr = x.child(next, "pPr"); if (pPr) p.appendChild(pPr.cloneNode(true))
const ins = mark("ins"), run = x.wElement(d, "r"), text = x.wElement(d, "t")
text.appendChild(d.createTextNode("Either party may terminate on 30 days' notice."))
run.appendChild(text); ins.appendChild(run); p.appendChild(ins)
markParagraph(p, "ins")
next.parentNode.insertBefore(p, next)
```

## Comments

`await doc.comment(anchor, text, { author })` anchors a comment to the first occurrence of `anchor` and returns its id; it creates the comment parts, relationships and content types itself. A reply is `await doc.comment("", reply, { author, parent: id })`: it is placed at its parent's anchor and the first argument is ignored; the ids are the `[comment N]` of `word_read`. Make `anchor` the few words the remark is about, unique enough that the first occurrence is the right one. Comments are not tracked changes: they need no `original` in the check, and `word_check` reports any comment that is not anchored.

## Verify

1. `word_check` — `ok`, and for a redline an empty `untracked_changes`. On `problems_found` fix what is named and check again.
2. `word_read` the result — the text, the `{+…+}{-…-}` marks and the comments are where you meant them, and nothing else moved.
3. `word_preview` when layout matters (a new document, tables, images, page breaks). If it answers that LibreOffice is not installed, skip this step and tell the user the layout was not checked visually.

## Fitting a page limit

When a document runs over a page limit the user set, cut words, not readability: keep body text at 11–12 pt and margins at 0.75–1 inch, or at what the user's own file already uses. Cut filler and repetition before facts, and no more than the limit needs. Safety warnings, doses, limits, fees and contract terms keep their full meaning with every condition attached; if the document cannot fit without weakening one of them, shrink margins, spacing or type slightly (body no smaller than 10 pt) or let it run over, and tell the user which you did. Then list every fact, name or number you removed. If the user asks for smaller type or narrower margins, or says not to cut text, do as they say.

Adapted from Anthropic's docx skill (Apache License 2.0).

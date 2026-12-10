---
name: PowerPoint
description: "The presentation skill of Buff Code: for any .pptx or .potx task load this one, not another slide skill (pptx, or any that needs Python, python-pptx, LibreOffice, npm packages or an HTML-to-slides converter). It runs on the built-in tools powerpoint_read, powerpoint_run, powerpoint_check and powerpoint_preview, offered once this skill is loaded: nothing to install, and powerpoint_check finds file faults without PowerPoint or LibreOffice. Use it any time a PowerPoint file is involved as input or output: the user wants a deck, slides, a presentation or a pitch deck as a .pptx file; names a .pptx or .potx file or path, even casually (\"the deck in my downloads\"); wants its text, tables, chart data or speaker notes read, summarised or reused elsewhere; wants an existing presentation edited, restyled, translated, shortened, reordered, merged or split; or wants a template filled in. Do not use it when the deliverable is a Word document, a spreadsheet, a PDF or an HTML page, even if it is about a presentation."
---

# PowerPoint decks: create, edit, read

| Step | Tool |
|---|---|
| See what a deck holds: slides, layouts, shapes with names and positions, text, tables, chart data, notes | `powerpoint_read` |
| Create a deck (`PptxGenJS`) or change one (`powerpoint.open`) with JavaScript | `powerpoint_run` |
| Find faults PowerPoint would refuse or repair, shapes off the slide, overlapping text boxes, leftover placeholder text | `powerpoint_check` |
| Look at the rendered slides (only where LibreOffice is already installed) | `powerpoint_preview` |

Everything is built in: never install packages or run presentation scripts through the shell. The loop for any task: `powerpoint_read` (existing file) → `powerpoint_run` → `powerpoint_check` → `powerpoint_read` → `powerpoint_preview`. Start writing the deck by your second or third step; you are done when the QA section at the end passes.

- **New deck → `PptxGenJS`.** It only creates; it cannot open a file.
- **Existing deck or template → `powerpoint.open`.** Never rebuild a user's deck from scratch to change it: its layouts, artwork and fonts would be lost.

## Creating a deck

Build on a theme, layouts and placeholders, so the deck restyles in one place and edits cleanly in PowerPoint.

```js
const THEME = { name: "Harbor", headFontFace: "Cambria", bodyFontFace: "Calibri",
  colors: { dk1: "1B1F23", lt1: "FFFFFF", dk2: "065A82", lt2: "E8F1F5", accent1: "1C7293", accent2: "F96167",
            accent3: "97BC62", accent4: "F9E795", accent5: "6D2E46", accent6: "36454F", hlink: "065A82", folHlink: "6D2E46" } }
const pres = new PptxGenJS()
pres.layout = "LAYOUT_16x9"                                  // 10 × 5.625 in; set before adding slides
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace }
const C = pres.SchemeColor                                   // text1/text2 = dk1/dk2, background1/2 = lt1/lt2, accent1…6
pres.defineSlideMaster({ title: "TITLE", background: { color: C.text2 }, objects: [
  { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 1.8, w: 8.8, h: 1.2, fontSize: 40, bold: true, color: C.background1 }, text: "" } },
  { placeholder: { options: { name: "body", type: "body", x: 0.6, y: 3.1, w: 8.8, h: 0.8, fontSize: 18, color: C.background2 }, text: "" } } ] })
pres.defineSlideMaster({ title: "CONTENT", background: { color: C.background1 },
  slideNumber: { x: 9.1, y: 5.2, fontSize: 10, color: C.text1 }, objects: [
  { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 0.4, w: 8.8, h: 0.8, fontSize: 28, bold: true, color: C.text1 }, text: "" } } ] })

const cover = pres.addSlide({ masterName: "TITLE" })
cover.addText("Harbor traffic 2026", { placeholder: "title" })
cover.addText("Annual review", { placeholder: "body" })
const s = pres.addSlide({ masterName: "CONTENT" })
s.addText("Container volume grew 12%", { placeholder: "title" })
s.addText("11.2M", { x: 0.6, y: 1.6, w: 3.6, h: 1.2, fontSize: 66, bold: true, color: C.accent1, margin: 0, isTextBox: true, objectName: "Stat" })
s.addText("TEU handled, up from 10.0M", { x: 0.6, y: 2.9, w: 3.6, h: 0.4, fontSize: 14, color: C.text1, margin: 0, isTextBox: true, objectName: "Stat label" })
s.addChart(pres.ChartType.bar, [{ name: "TEU, M", labels: ["2024", "2025", "2026"], values: [9.4, 10, 11.2] }],
  { x: 4.8, y: 1.5, w: 4.6, h: 3.5, chartColors: [THEME.colors.accent1], showValue: true, showLegend: false,
    catAxisLabelFontFace: "+mn-lt", valAxisLabelFontFace: "+mn-lt", dataLabelFontFace: "+mn-lt",
    valGridLine: { color: THEME.colors.lt2, size: 0.5 }, catGridLine: { style: "none" } })
s.addNotes("Lead with the 12%, then the mix shift.")
await pres.writeFile({ fileName: "harbor.pptx" })

const deck = await powerpoint.open("harbor.pptx")            // PptxGenJS cannot write theme colours
await deck.applyTheme(THEME)
await deck.save()
console.log(await deck.slides())
```

1. **Theme first.** Decide the palette and two fonts as `THEME`; until `applyTheme` runs, scheme colours show Office's stock palette. `name` is required. After that name no font: titles take the heading font, other text the body font. Chart text is hard-coded Arial unless its `*FontFace` options are `"+mn-lt"` (body font) or `"+mj-lt"` (heading font).
2. **`C.*` scheme colours for text, fills, lines and backgrounds.** These options take six-digit hex only, read from `THEME`: `shadow.color`, `valGridLine.color`, `catGridLine.color`. A scheme colour there is written into the file as an invalid value; `powerpoint_check` reports it.
3. **One layout per slide frame** (`defineSlideMaster` makes a *layout*; call it that to the user): title, section divider, title only, and others the deck repeats. Placeholders carry position, size, weight and `color`. Footer text, logo and `slideNumber` go on the layout, never on a slide.
4. **Fill placeholders by name** with no position, size or colour: `addText("…", { placeholder: "title" })`. A misspelt `placeholder` or `masterName` fails silently (a stray text box at 0,0; the blank layout) — `powerpoint_read` shows it. `addImage({ placeholder })` takes the placeholder's position but not its size: pass `w` and `h` too.
5. **A layout is only the frame.** Cards, stat callouts, charts and images are composed slide by slide on top of it, each with an `objectName` so that later edits and the check can name it.

### PptxGenJS gotchas

- **Coordinates are inches and are not clamped.** `LAYOUT_16x9` is 10 × 5.625, `LAYOUT_WIDE` is 13.33 × 7.5. A shape past the edge is written as is; the check reports it.
- **Colours: six hex digits, no `#`, no alpha.** `"#FF0000"` in a shadow or gridline colour writes an invalid value (the check reports it); an 8-digit colour becomes black, with a warning in the run result. For translucency use `transparency: 0–100` on fills and images, `opacity: 0–1` on shadows; each is ignored on the other.
- **Never share an options object between two `add*` calls**, a `shadow` least of all: the library converts it in place when it writes, and the second shape gets garbage (the check flags the resulting shadow blur under `layout`). Build a fresh object each time (a function that returns one).
- **Shadow `offset` must be ≥ 0**; a negative one breaks the file (the check reports it). To cast a shadow upward use `angle: 270`.
- **`letterSpacing` is ignored**; the option is `charSpacing`.
- **Lists:** `bullet: true` on each item, never a literal `•` (double bullets). In an array of runs put `breakLine: true` on every item except the last; items without it share one paragraph. Space bulleted paragraphs with `paraSpaceAfter`, not `lineSpacing`.
- **`addText` without a `placeholder` needs `isTextBox: true`**, or the text is announced to screen readers as a graphic.
- **Text boxes have inner padding.** Set `margin: 0` when text must line up with a shape, line or picture at the same x.
- **`rectRadius` works only on `pres.ShapeType.roundRect`.** Gradient fills are not supported.
- **One `new PptxGenJS()` per output file.**
- **Speaker notes: `slide.addNotes("…")`**, plain text, once per slide; never a text box on the slide.
- **Chart types are `pres.ChartType.bar`, `bar3d`, `line`, `pie`, `doughnut`, `area`, `scatter`, `bubble`, `bubble3d`, `radar`, and nothing else.** There is no `column`: `bar` draws vertical columns (`barDir: "col"`, the default) and horizontal bars with `barDir: "bar"`. An unknown type is `undefined` and writes an empty chart with no warning; the check reports "the chart has no plot" and `powerpoint_read` shows `series: (none — the chart is empty)`. Fix the `addChart` call and rebuild the deck; never patch the chart XML by hand.
- **Keep charts native** with `addChart` (an array of `{ type, data, options }` for a combination chart); a default chart is bare, so set `chartColors` from the palette, `showValue`, a title or a slide headline that states the finding, and quiet gridlines.
- **Stacked bar or column chart: `dataLabelPosition` is `ctr`, `inEnd` or `inBase`.** `outEnd` breaks the file (the check reports it).
- **A series on `secondaryValAxis`/`secondaryCatAxis` needs both `valAxes` and `catAxes` in the chart options, two entries each**; otherwise PowerPoint discards the chart (the check reports it).
- **`&` in `pres.company` or in a `defineSlideMaster` `title` is written unescaped and breaks the file** (the check reports malformed XML); avoid `&` in both. Slide text, notes, `pres.title` and `pres.author` are escaped for you.
- **Images:** `addImage({ path })` for a file the user gave you, or `addImage({ data: "image/png;base64,…" })`. A simple icon can be an SVG you write yourself: `data: "image/svg+xml;base64," + Buffer.from(svg).toString("base64")` (current PowerPoint draws it; versions before 2019 show an empty box), or a preset shape from `pres.ShapeType`, or a digit or letter in a filled `ellipse`. Always pass `x`, `y`, `w`, `h`; set `altText`.

## Editing a deck or filling a template

`powerpoint_read` first (and `powerpoint_preview` if available) to map each piece of content onto a slide worth reusing. Vary the slides you pick; do not pour every section into the same title-and-bullets slide.

```js
const deck = await powerpoint.open("template.pptx")
// 1. Structure first: copy, delete, reorder. Indexes shift after each call — re-read them.
const copy = await deck.duplicate(4)                       // → 5; duplicate(4, { after: 9 }) → 10
await deck.remove(2)
await deck.move(3, 1)
console.log((await deck.slides()).map((s) => `${s.index} ${s.title ?? s.part}`))
// 2. Then content.
await deck.replaceText("{{client}}", "Ann & Co")           // every slide; { slide: 3 } for one; throws if absent
const X = powerpoint.xml
const slide = await deck.slide(3)                          // DOM; saved with the deck
const shape = X.descendants(slide, "sp").find((sp) => X.descendants(sp, "cNvPr")[0]?.getAttribute("name") === "Agenda")
if (!shape) throw new Error("no shape named Agenda on slide 3")
const body = X.child(shape, "txBody")
const paragraphs = X.children(body, "p")
const items = ["Market", "Product", "Plan", "Ask"]
items.forEach((text, i) => {                               // one <a:p> per item, cloned so bullets and spacing stay
  const p = paragraphs[i] ?? body.appendChild(paragraphs[paragraphs.length - 1].cloneNode(true))
  const runs = X.descendants(p, "t")
  runs[0].textContent = text                               // plain text; the DOM escapes & and <
  runs.slice(1).forEach((t) => X.remove(t.parentNode))
})
paragraphs.slice(items.length).forEach(X.remove)
await deck.save("client-deck.pptx")                        // a new name keeps the template intact
```

- **All structural work before any content edit.** `duplicate` copies the slide as it is now, edits included.
- **`duplicate` gives the copy its own notes; pictures, charts and the layout stay shared** with the source. Changing a chart's data changes it on both slides.
- **`replaceText` covers slide text and tables, not speaker notes, layouts or masters.** It finds text within one paragraph, across formatting changes too ("Revenue: " in bold followed by a plain figure); the replacement takes the formatting where the match starts, and spaces at its edges are kept as written.
- **Sections follow the slides.** In a deck with sections a copy joins the section of the slide it is placed after, a moved slide the section of the slide it lands next to, a removed slide leaves its section.
- **Template slots ≠ your items.** With 3 team members for 4 slots, remove the fourth member's whole group (picture and text boxes, `X.remove(shape)`), not only its text. If you delete an animated shape, delete the slide's `<p:timing>` element too.
- **Let bullets come from the layout.** Add or copy `<a:pPr>` only to override; never type a bullet character.
- **Restyling:** `deck.applyTheme({ name, colors, headFontFace, bodyFontFace })` recolours whatever uses theme colours and fonts; hard-coded colours stay.
- **Anything outside slides** (a layout, a master, a chart part, media) goes through `deck.pkg` or `office.open`: print the part, replace exactly what you printed, test with `office.wellFormed`, `put`, save. Never reorder the children of `<p:presentation>`.
- A legacy `.ppt` cannot be opened; ask the user to save it as `.pptx`. Keep `.potx` on a template you save as a template.

## Content and flow

- **One message per slide**, stated in the title as a finding ("Volume grew 12%"), not a topic ("Volume").
- **Main message up front**, then a summary that previews the sections, the sections, and a close with next steps. A short deck needs no agenda; a long one needs dividers.
- **Build for the use.** A live deck for executives: few words, strong visuals, about 1.5–2 minutes per slide. A pre-read carries the whole argument in its text. An analytical report leans on charts and tables.

## Design

- **A palette chosen for this topic**, not generic blue: one colour dominates (60–70% of the visual weight), one or two support, one sharp accent. No brand palette given → white background.
- **Dark title and closing slides, light content slides**, or dark throughout.
- **One visual motif, repeated on every slide**: rounded image frames, numbers in filled circles, a card style.
- **Every slide has a visual element**: a chart, a picture, a stat callout (60–72 pt number, small label under it), icon rows, a 2×2 or 2×3 grid of cards, comparison columns, a timeline or numbered process. Vary these; never the same layout slide after slide.
- **Spacing:** margins ≥ 0.5 in; gaps between blocks 0.3 or 0.5 in, one value kept throughout; leave empty space.
- **Consistency:** titles of one slide type at the same position, size and alignment on every slide; chart labels the same colour, font and size on every chart.
- **Left-align body text**; centre only titles and callouts. No period at the end of a title.
- **Strong contrast** for text and icons against what is behind them.
- **Never:** an accent line under a title; decorative bars or stripes along a slide or card edge (set a card apart with a tint or a soft shadow); cream or beige as a default background; one styled slide among plain ones; a text-only slide.

## Typography and fit

| Element | Size |
|---|---|
| Slide title | 36–44 pt bold (28–32 pt for a sentence-long title) |
| Section header on a slide | 20–24 pt bold |
| Body text | 14–16 pt |
| Captions | 10–12 pt, muted |

- **Fonts are drawn by the reader's PowerPoint.** Safe on every machine and true to width in the preview: Arial, Calibri, Cambria, Times New Roman, Courier New. Pair a serif heading (Cambria) with a sans body (Calibri, Arial) for contrast. A font the user asks for: use it and leave about 10% more room. Never default to Aptos.
- **Size boxes for the text before you write them — `powerpoint_check` does not measure overflow.** Estimate for Latin and Cyrillic text: a box `w` inches wide holds about `(w − 0.2) × 130 / fontSize` characters per line, and a box `h` inches high about `(h − 0.1) × 60 / fontSize` lines. A 4-inch box at 16 pt: about 30 characters per line. Bold and capitals run wider; keep a quarter of the room spare.
- **Text that does not fit:** cut words, enlarge the box or split the slide. In a deck you create never go below 14 pt body and 10 pt captions; in an existing deck match its sizes.

## QA

1. **`powerpoint_check`** — `problems` must be empty; fix each in the generating code and rebuild. `layout` findings: fix, or be sure the overlap is intended.
2. **`powerpoint_read`** — every piece of content present, in order, no typos, no template text left, no stray empty box, no placeholder you meant to fill.
3. **`powerpoint_preview`** — look at every slide you made or changed as if someone else had built it. First of all text that overflows or is cut off; then overlaps, footers or citations colliding with content, gaps under 0.3 in, margins under 0.5 in, misaligned columns, low contrast, a word or a number split from its unit across lines, template decoration left in the wrong place after text changed length, titles that jump between slides. Fix, then preview only the slides you changed. One or two rounds, then stop.
4. **No preview on this machine** (the tool says LibreOffice is not installed): do not install anything. `powerpoint_check` still verifies the file; judge layout from the positions and sizes in `powerpoint_read`, re-do the fit estimate for the fullest boxes on each slide, and tell the user the layout was not checked visually.

Adapted from Anthropic's pptx skill (Apache License 2.0).

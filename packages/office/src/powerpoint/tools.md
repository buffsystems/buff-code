## read
Show a PowerPoint deck (.pptx, or a .potx template) as text: the slide size in inches, then every slide in order with its part name and layout name, and each shape on it as `- "name" (kind) @ x,y w×h in` followed by its text, one line per paragraph, indented by list level. Tables come as Markdown tables; a chart as its type, part, title, categories and series values, or `series: (none — the chart is empty)` when it has no data (a chart type the library did not recognise); a picture with its alt text; speaker notes as a `Notes:` line.

Call it:
- before you edit, summarise or answer a question about an existing deck or template — plan edits from its slide numbers, shape names and positions;
- after `powerpoint_run` saved a deck, to confirm the text, the slide order and that nothing is missing or left over.

This, not the generic `read` file tool: a deck is a binary ZIP that `read` cannot show. A legacy .ppt is refused ("not an Office Open XML file"): ask the user to save it as .pptx.

Parameter: `path` (relative to the project folder or absolute). The whole deck is returned.

Reading the result: kind is `shape`, `picture`, `frame` (table or chart), `group`, `connector`, or `placeholder <type> #<idx>` for a slot of the slide's layout. `@ from layout` means the shape has no position of its own and sits where its layout puts it. Positions are inches from the top-left corner of the slide. Not shown: fonts, sizes, colours, fills, the pictures themselves, animations, comments, and what the layouts and masters draw behind the slide — for how a slide looks use `powerpoint_preview`; for an attribute, print the slide XML in `powerpoint_run`.

## run
Run JavaScript that creates or changes a deck. Your code is the body of an async function (use `await` and `return` directly). Already in scope, nothing to install or import:
- `PptxGenJS` (4.0.1) — build a new deck: `const pres = new PptxGenJS()` … `await pres.writeFile({ fileName })`. It cannot open an existing file;
- `powerpoint` — `const deck = await powerpoint.open(path)` edits an existing deck, everything it does not touch stays as it was:
  - `await deck.slides()` → `[{ index, part, layout, title }]`, `index` counting from 1 in show order;
  - `await deck.duplicate(index, { after })` → the copy's index (placed after `after`, by default right after its source); `await deck.remove(index)`; `await deck.move(from, to)` (the slide ends up at position `to`). In a deck with sections all three keep the section list in step: a copy or a moved slide joins the section of the slide it is placed next to;
  - `await deck.replaceText(find, replacement, { slide })` → number of replacements across all slides, or one slide. It matches within one paragraph, across formatting changes too; the replacement takes the formatting where the match starts and keeps its edge spaces; throws when `find` is nowhere;
  - `await deck.slide(index)` → the slide's XML as a DOM; changes to it are written on save. `powerpoint.xml` has the helpers: `descendants(node, localName)`, `children(node, localName?)`, `child(node, localName)`, `ancestor(node, localName)`, `remove(node)`, `parse(xml)`, `serialize(document)`;
  - `await deck.applyTheme({ name, colors, headFontFace, bodyFontFace })` — rewrites the theme; `name` is required (it throws without one); `colors` is any of `dk1 lt1 dk2 lt2 accent1`…`accent6 hlink folHlink`, each six hex digits without `#`;
  - `await deck.save(target?)` — overwrites the source when no target is given; after `remove` it also deletes the parts nothing refers to any more. `deck.pkg` is the package below;
- `office` — `await office.open(path)` gives any Office file as its XML parts: `parts()`, `has(part)`, `text(part)`, `bytes(part)`, `put(part, content)`, `remove(part)`, `save(target?)`. Helpers: `office.relationships(xml)`, `office.relsOf(part)`, `office.resolve(fromPart, target)`, `office.attribute(tag, name)`, `office.escape(text)`, `office.unescape(text)`, `office.wellFormed(xml)` (undefined when the XML parses, else the error), `office.fs` (node:fs/promises), `office.path`;
- `JSZip`, `console`.

Call it the moment you need to write a .pptx: create a deck, add, copy, delete or reorder slides, change text, tables, shapes or the theme, fill in a template, or inspect something `powerpoint_read` does not show (a font size, a fill, a raw XML part).

This, not a script run through the shell: the shell has no presentation libraries and none may be installed. `require` and imports of other packages do not exist here; Node built-ins load with `await import("node:os")`.

Parameter: `code`. Relative paths resolve in the project folder. The result is everything printed with `console.log` plus the returned value; a thrown error comes back as a tool error, `TypeError: message`, after the output printed before it. Warnings that `PptxGenJS` itself prints (a rejected colour, an unknown section title) are part of the result: read them and fix the cause. Print what you wrote (file path, slide list) so the result proves the work.

After the file is saved: `powerpoint_check`, then `powerpoint_read`, then `powerpoint_preview`.

## check
Inspect a saved deck without rendering it and report what is wrong. It changes nothing in the file and needs neither PowerPoint nor LibreOffice.

Call it after every `powerpoint_run` that saved a deck, and before you tell the user the file is ready. Also call it on a deck as you received it when you need to know which problems were there before your edit.

Parameter: `path`.

Returns JSON:
- `status` — `ok`, or `problems_found` when either list below is non-empty;
- `slides` — the slide count;
- `problems` — faults that make PowerPoint refuse the file or offer to repair it: an XML part that does not parse (an unescaped `&` included, in text or in an attribute), a colour value that is not six hex digits (`#EEEEEE`, a theme colour name), a shadow with a negative distance or blur, a part without a content type, a relationship to a part that is not in the file, two slides sharing one notes part, and chart faults (a chart with no plot — the chart type was not recognised when the deck was generated — or with no data series, data labels at `outEnd` on a stacked bar chart, a chart group whose axes are not declared, a non-numeric axis value, series sharing one order number, an unknown dash style). Each line names the part and the fix;
- `layout` — per slide: a shape past a slide edge (with the distance), two text boxes that overlap (with the overlap size), text that looks like an unfilled placeholder (`XXXX`, `lorem ipsum`, `TODO`, `[insert…`, `Click to add…`), a shadow blurred over more than 2 in (the sign of one options object shared between two shapes).

`problems`: fix every one in your generating code and rebuild; never hand over a deck that has any. `layout`: fix, unless an overlap is one you intend (a label placed on a card that carries its own text).

`ok` is not proof the deck is right. The check does not measure whether text fits its box and does not see shapes positioned by their layout. Whether text overflows or is cut off is visible only in `powerpoint_preview`.

## preview
Render slides as PNG images so you can see them: text that overflows or is cut off, overlaps, alignment, spacing, contrast.

Call it after `powerpoint_check` is clean, on every slide you created or changed, and again on the slides you fixed. Also call it on a template before filling it, to choose which slides to reuse. Text and order are verified with `powerpoint_read`, file faults with `powerpoint_check`, not here.

It works only if LibreOffice is already installed on this machine. If the result says LibreOffice is not installed, there is no visual preview: do not retry and do not install anything; `powerpoint_check` still verifies the file's structure, layout is judged from the positions, sizes and text in `powerpoint_read`, and the user is told the layout was not checked visually. If LibreOffice is present but Poppler (`pdftoppm`) is not, the result is the path of a PDF written next to the deck as `<name>.preview.pdf` instead of images.

Parameters: `path`; `pages` — a list of slide numbers starting at 1, or null for all slides. On a long deck ask for the slides you need.

The images come from LibreOffice, not PowerPoint: a font it lacks is drawn with a substitute of another width, so the fit of text in such a font is approximate.

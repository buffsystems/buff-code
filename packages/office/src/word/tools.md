## read
Show a Word document (.docx, .dotx) as text: the body in reading order with every paragraph numbered `¶N`, headings, lists, tables, links, images, tracked changes with their authors, comments, headers and footers.

Call it:
- before you edit, review or answer a question about an existing document — copy the phrases you will replace or comment on from its output, character for character;
- after `word_run` saved a file, to confirm what landed in it;
- when you need to see which tracked changes and comments a document carries, and by whom.

This, not the generic `read` file tool: a .docx is a binary ZIP that `read` cannot show. A legacy .doc is refused ("not an Office Open XML file"): ask the user to save it as .docx.

Parameter: `path` (relative to the project folder or absolute).

Reading the output:
- `¶N` is the paragraph's index for `doc.paragraph(N)` and `doc.paragraphs()` in `word_run`, everywhere: in table cells and inside content controls (a generated table of contents) too. Empty paragraphs are counted but not shown, so numbers skip.
- Title is `#`, Heading 1 is `##`, Heading 2 is `###`; list items start with `-` or `1.`; any other named style follows the text as `(style: Name)`.
- A table is a Markdown table; each paragraph in a cell carries its `¶N`, paragraphs and line breaks inside one cell are joined with `<br>`, and a table inside a cell is `[nested table: …]`.
- A tab is shown as a tab character and a line break inside a paragraph starts a new line with no `¶`; in `word_run` they are `\t` and `\n` of the paragraph's text.
- `{+text+}` is a tracked insertion, `{-text-}` a tracked deletion; the line "Tracked changes by: …" at the top names the authors. No such line means no tracked changes in the body.
- `[comment N]` marks where comment N is anchored (a reply follows its parent's mark), `[footnote N]` a footnote reference. After `---` at the end come the footnote and endnote texts, the comment texts with authors, and the text of each header and footer with its part name.
- `[text](url)` is a hyperlink, `![description](part)` an image, `[page break]` a page break.

Not shown: character formatting (bold, font, size, colour) and field values such as page numbers.

## run
Run JavaScript that creates or changes a Word document. Your code is the body of an async function (use `await` and `return` directly). Already in scope, nothing to install or import:
- `docx` (9.16.2) — build a new document: `new docx.Document({...})`, then `await office.fs.writeFile(path, await docx.Packer.toBuffer(doc))`. It cannot open an existing file.
- `word` — `const doc = await word.open(path)` opens an existing document for editing in place; everything you do not touch stays as it was:
  - `doc.paragraphs()` → `[{ index, style?, text }]` (text as it reads with all changes accepted; a tab is `\t`, a line break `\n`); `doc.paragraph(index)` → that paragraph's `w:p` DOM element;
  - `doc.replace(find, replacement, { author }?)` → number of replacements. Replaces every occurrence in the body, table cells included; throws when there is none. With `author` each replacement is a tracked change by that author; without it the text is changed directly. Only the words that differ are changed or tracked: whole words common to the start and to the end of `find` and `replacement` are left untouched, so a long `find` (for a unique match) still yields a minimal change, and the new text takes the formatting of the first character actually replaced. An empty `replacement` deletes the whole phrase; `\t` and `\n` in either argument are a tab and a line break;
  - `await doc.comment(anchor, text, { author, parent }?)` → the new comment's id. Anchors the comment to the first occurrence of `anchor`; `parent` (a comment id) makes it a reply placed at the parent's anchor, with `anchor` ignored (pass `""`);
  - `doc.acceptAll(author?)`, `doc.rejectAll(author?)` — resolve all tracked changes in the body, or only that author's;
  - `doc.mergeRuns()` — join adjacent runs with identical formatting (`replace` and `comment` do this themselves);
  - `doc.document` (the DOM of `word/document.xml`), `doc.pkg` (the package, as `office.open` returns it);
  - `await doc.save(target?)` — overwrites the source when no target is given. Nothing is written before `save`.
  - `word.xml` — DOM helpers: `children(node, name?)`, `child(node, name)`, `descendants(node, name)`, `ancestor(node, name)` (names are local, without `w:`), `wAttr(element, name)`, `wElement(document, name, attributes?)` (creates `w:name` with `w:` attributes), `remove(node)`, `unwrap(element)`, `parse(xml)`, `serialize(document)`, `XMLSerializer`.
- `office` — `await office.open(path)` gives any Office file as its parts: `parts()`, `has(part)`, `text(part)`, `bytes(part)`, `put(part, content)`, `remove(part)`, `save(target?)`. Helpers: `office.relationships(xml)`, `office.relsOf(part)`, `office.resolve(fromPart, target)`, `office.attribute(tag, name)`, `office.escape(text)`, `office.unescape(text)`, `office.wellFormed(xml)` (undefined when the XML parses, else the error), `office.fs` (node:fs/promises), `office.path`;
- `JSZip`, `console`.

Call it the moment you need to write a Word file: create a document, replace or delete text, make tracked changes (a redline), add comments or replies, accept or reject changes, edit a header, footer or any XML part, or inspect something `word_read` does not show (formatting, raw XML).

This, not a script run through the shell: the shell has no Word libraries and none may be installed. `require` and imports of other packages do not exist here; Node built-ins load with `await import("node:os")`.

Parameter: `code`. Relative paths resolve in the project folder. The result is everything printed with `console.log` (warnings a library prints included) plus the returned value; a thrown error comes back as a tool error, `TypeError: message`, after the output printed before it. Print what you changed (file path, replacement counts, comment ids) so the result proves the work; throw before `save` when a count is not the one you expected.

`replace` and `comment` find text only inside one paragraph of the body and only in plain text runs. For a phrase that is visible but runs into an existing tracked change, a field, a hyperlink or a picture they throw "crosses a tracked change, field, hyperlink or picture"; for text in a header, footer or footnote, or spanning two paragraphs, "was not found in the document body". Change those through the DOM (`doc.paragraph(n)`) or the part's XML (`doc.pkg`).

After the file is saved: `word_check`, then `word_read`.

## check
Check a Word document (.docx, .dotx) without opening Word; the file is not changed. It reports:
- package integrity: XML parts that do not parse, parts with no content type, relationships that point to a missing part — the faults that make Word offer to "repair" a file;
- tracked-change structure: a change with no id or author, duplicate ids, deleted text stored as `w:t` instead of `w:delText`;
- comment structure: an anchor with no comment, a range with no end, a comment that is not anchored in the text and is therefore invisible;
- with `original`: every paragraph whose text differs between the two files once the tracked changes of `author` are rejected in both — that is, text changed without tracking.

Call it after every `word_run` that saved a document and before you tell the user the file is ready. For a redline always pass `original` (the untouched source file) and `author` (the exact name you tracked under).

Parameters: `path`; `original` — the file as it was before your edits, or null; `author` — the name your tracked changes carry, or null. With `original` and a null `author`, the tracked changes of every author are rejected in both files, so a change tracked under any name passes.

Returns JSON: `status` (`ok` or `problems_found`), `problems` (list of strings), `paragraphs`, `tracked_changes` (`insertions`, `deletions`, `authors`), `comments`, and with `original` — `untracked_changes`, which also makes the status `problems_found` when not empty: `{ paragraph, original, now }` per differing paragraph — both texts for a changed paragraph, `original: null` for one added without tracking, `now: null` (and `paragraph: null`) for one removed. Paragraphs are aligned by content, so an added or removed paragraph does not disturb the rest. `paragraph` is the `¶N` of `word_read` for the checked file.

`ok` means the package and the change and comment markup are consistent. It is not a schema validation and says nothing about content or layout: confirm the text with `word_read`.

## preview
Render a document's pages as PNG images so you can see layout: page breaks, tables, images, headers and footers, fonts, spacing.

Call it after you created a document or changed how one looks and the look matters to the request, or when the user asks how the file appears. Text, tracked changes and comments are verified with `word_check` and `word_read`, not here.

It works only if LibreOffice is already installed on this machine. If the result says LibreOffice is not installed, there is no visual preview: do not retry and do not install anything; continue with `word_check` and `word_read`. If LibreOffice is present but Poppler (`pdftoppm`) is not, the result is the path of a PDF written next to the document as `<name>.preview.pdf` instead of images.

Parameters: `path`; `pages` — a list of page numbers starting at 1, or null for all pages. Ask for the pages you need in a long document.

import { afterEach, expect, test } from "bun:test"
import { settle } from "../../../test/render"
import { renderSessionSlot } from "../../test"
import type { Files } from "./model"
import { FilePreview } from "./preview"

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

test("a Markdown file's preview is the rendered document, as in the Solid window — not its source again", async () => {
  const view = renderSessionSlot(
    <FilePreview files={{} as Files} path="README.md" source={"# Tea shop\n\n- **catalog**"}>
      <span data-testid="source" />
    </FilePreview>,
  )
  cleanup.push(view.unmount)
  await settle()
  expect(view.element.querySelector('[data-component="buff-preview-markdown"] [data-component="markdown"]')).not.toBeNull()
  expect(view.element.querySelector('[data-component="buff-preview-markdown"] pre')).toBeNull()
})

test("an HTML file's preview is the page in a sandboxed frame; Source shows the file (#808)", async () => {
  const view = renderSessionSlot(
    <FilePreview files={{} as Files} path="out/report.html" source={"<h1>Report</h1>"}>
      <span data-testid="source" />
    </FilePreview>,
  )
  cleanup.push(view.unmount)
  await settle()
  const frame = view.element.querySelector<HTMLIFrameElement>('[data-component="buff-preview-page"]')
  expect(frame?.getAttribute("srcdoc")).toBe("<h1>Report</h1>")
  expect(frame?.getAttribute("sandbox")).not.toContain("allow-same-origin")
  view.element.querySelector<HTMLButtonElement>('[data-action="buff-preview-source"]')?.click()
  await settle()
  expect(view.element.querySelector('[data-testid="source"]')).not.toBeNull()
  expect(view.element.querySelector('[data-component="buff-preview-page"]')).toBeNull()
})

// #1045, #1046: the panel's preview was dressed as the attachment dialog (`.buff-preview`, 70vh
// high, a scroller of its own): a document stopped at 70% of the window, and its source — a
// virtualized view scrolled by the panel — drew a screenful and never scrolled.
test("the panel's preview is not the attachment dialog's box: the panel scrolls it whole", async () => {
  const view = renderSessionSlot(
    <FilePreview files={{} as Files} path="README.md" source={"# Tea shop"}>
      <span data-testid="source" />
    </FilePreview>,
  )
  cleanup.push(view.unmount)
  await settle()
  const box = view.element.querySelector('[data-component="buff-preview"]')
  expect(box).not.toBeNull()
  expect(box?.classList.contains("buff-preview")).toBe(false)
})

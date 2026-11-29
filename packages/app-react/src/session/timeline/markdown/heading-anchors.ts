// A document's table of contents (#1001): its headings carry their anchors as GitHub makes them,
// and a `#anchor` link scrolls to its heading in place — no hash navigation of the app.
import { headingAnchors } from "@buff/ui/chat-logic"

/** Marks each heading of the rendered text with its anchor. */
export function markHeadings(root: Element) {
  const headings = Array.from(root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"))
  headingAnchors(headings.map((h) => h.textContent ?? "")).forEach((anchor, n) =>
    headings[n]!.setAttribute("data-md-heading", anchor),
  )
}

/** A click on a link to a heading of the same text: scrolls there; true when it was one. */
export function goToHeading(root: Element, target: EventTarget | null): boolean {
  const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href^="#"]') : null
  if (!link || !root.contains(link)) return false
  const raw = (link.getAttribute("href") ?? "").slice(1)
  const anchor = (() => {
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  })()
  const heading = Array.from(root.querySelectorAll<HTMLElement>("[data-md-heading]")).find(
    (h) => h.dataset.mdHeading === anchor,
  )
  heading?.scrollIntoView({ behavior: "smooth", block: "start" })
  return true
}

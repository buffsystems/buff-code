// A finished step's title stands still (#1155): the design system's shimmer runs on the mere
// presence of `data-active`, so a stopped one must not carry the attribute at all — a sweep left
// running on every finished «Выполнить» repainted the timeline each frame and, at Windows'
// fractional scales, shook the thought heads beside it.
import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Shimmer } from "./basic-tool"

test("a stopped shimmer carries no data-active", () => {
  const html = renderToStaticMarkup(<Shimmer text="Выполнить" active={false} />)
  expect(html).not.toContain("data-active")
})

test("a running shimmer is marked active", () => {
  const html = renderToStaticMarkup(<Shimmer text="Выполнить" active />)
  expect(html).toContain('data-active="true"')
})

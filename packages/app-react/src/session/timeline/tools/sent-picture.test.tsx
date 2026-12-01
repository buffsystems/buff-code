// Buff (#1033): a picture the agent handed over is a tile that opens it large — and a file the
// agent redraws after it was shown is read again, never left as it was.
import { afterEach, expect, test } from "bun:test"
import { act } from "react"
import { render, settle } from "../../../test/render"
import { SentPicture } from "./sent-picture"

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

const labels = { list: "Pictures", open: "Open picture" }
const png = (text: string) => new Blob([text], { type: "image/png" })

function mount(
  read: (path: string) => Promise<Blob | undefined>,
  more: { stamp?: unknown; waitMs?: number } = {},
) {
  const seen = { opened: [] as string[], unread: 0 }
  const node = (stamp: unknown) => (
    <SentPicture
      path="out/preview.png"
      name="preview.png"
      read={(path) => read(path)}
      stamp={stamp}
      waitMs={more.waitMs}
      labels={labels}
      onOpen={(src, name) => seen.opened.push(`${name}:${src}`)}
      onUnread={() => seen.unread++}
    />
  )
  const view = render(node(more.stamp ?? false))
  cleanup.push(view.unmount)
  return { view, seen, node }
}

test("the picture is a tile: a place held while it is read, then the picture, and a click opens it large", async () => {
  const state = { give: undefined as ((blob: Blob) => void) | undefined }
  const { view, seen } = mount(() => new Promise((done) => (state.give = done)))
  const tile = () => view.element.querySelector(".ui-picture")
  expect(view.element.querySelector('ul[aria-label="Pictures"]')).not.toBeNull()
  expect(tile()?.querySelector(".ui-picture__blank")).not.toBeNull()
  expect(tile()?.querySelector("img")).toBeNull()
  state.give?.(png("one"))
  await settle()
  const img = tile()?.querySelector("img")
  expect(img?.getAttribute("src")).toStartWith("blob:")
  expect(tile()?.querySelector(".ui-picture__name")?.textContent).toBe("preview.png")
  const open = view.element.querySelector<HTMLButtonElement>('button[aria-label="Open picture: preview.png"]')
  open?.click()
  expect(seen.opened).toEqual([`preview.png:${img?.getAttribute("src")}`])
  expect(seen.unread).toBe(0)
})

test("shown → the file is rewritten → the chat stops working → the tile shows the new picture", async () => {
  const disk = { bytes: "first", reads: 0 }
  const texts = new Map<string, string>()
  const create = URL.createObjectURL
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    const url = create(blob)
    void (blob as Blob).text().then((text) => texts.set(url, text))
    return url
  }
  cleanup.push(() => (URL.createObjectURL = create))
  const { view, node } = mount(async () => (disk.reads++, png(disk.bytes)), { stamp: true })
  await settle()
  const src = () => view.element.querySelector("img")?.getAttribute("src") ?? ""
  const first = src()
  await settle()
  expect(texts.get(first)).toBe("first")
  // The agent redraws the same file; the tool call's record does not change.
  disk.bytes = "second"
  // Nothing says the file changed until the chat's state does.
  expect(disk.reads).toBe(1)
  act(() => view.rerender(node(false)))
  await settle()
  await settle()
  expect(disk.reads).toBe(2)
  expect(src()).not.toBe(first)
  expect(texts.get(src())).toBe("second")
})

test("a file that gives no picture is told to the caller — it becomes a file's card", async () => {
  const { seen } = mount(async () => undefined)
  await settle()
  expect(seen.unread).toBe(1)
  const failing = mount(async () => {
    throw new Error("gone")
  })
  await settle()
  expect(failing.seen.unread).toBe(1)
})

// #1038: a tile never waits for good.
test("a file that does not come in time gives the tile's place to the card; one that came in time stays a tile", async () => {
  const never = mount(() => new Promise(() => undefined), { waitMs: 20 })
  expect(never.view.element.querySelector(".ui-picture__blank")).not.toBeNull()
  expect(never.seen.unread).toBe(0)
  await new Promise((done) => setTimeout(done, 40))
  await settle()
  expect(never.seen.unread).toBe(1)
  const quick = mount(async () => png("one"), { waitMs: 20 })
  await settle()
  await new Promise((done) => setTimeout(done, 40))
  await settle()
  expect(quick.seen.unread).toBe(0)
  expect(quick.view.element.querySelector("img")).not.toBeNull()
})

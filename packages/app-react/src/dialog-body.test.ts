import { expect, test } from "bun:test"
import { Glob } from "bun"
import path from "node:path"

// A dialog's content goes into DialogBody: it gives the frame its padding and scrolls what does not
// fit. Content put straight into Dialog touched the frame and ran out of the window (#1115).
// The command palette lays out its own padded list.
const ownLayout = new Set(["commands/palette.tsx"])

test("every dialog puts its content into DialogBody", async () => {
  const root = path.join(import.meta.dir)
  const bare: string[] = []
  for await (const file of new Glob("**/*.tsx").scan(root)) {
    if (ownLayout.has(file)) continue
    const source = await Bun.file(path.join(root, file)).text()
    for (const open of source.matchAll(/<Dialog\b/g)) {
      const end = source.indexOf("</Dialog>", open.index)
      const inside = source.slice(open.index, end < 0 ? undefined : end)
      if (!/<Dialog(Body|Footer)\b/.test(inside.slice(1)))
        bare.push(`${file}:${source.slice(0, open.index).split("\n").length}`)
    }
  }
  expect(bare).toEqual([])
})

import { expect, test } from "bun:test"
import { memoryStorage } from "../../test/storage"
import { createModelPreferences } from "./preferences"

test("visibility, recent and variants persist in the Solid window's model key", async () => {
  const storage = memoryStorage({ model: JSON.stringify({ user: [], recent: [], variant: {} }) })
  const prefs = createModelPreferences(() => storage, () => 7)
  await prefs.ready
  const key = { providerID: "anthropic", modelID: "sonnet" }
  prefs.setVisibility(key, false)
  prefs.setVisibility(key, true)
  prefs.pushRecent(key)
  prefs.pushRecent(key)
  prefs.setVariant(key, undefined)
  expect(prefs.visibility(key)).toBe("show")
  expect(prefs.recent()).toEqual([key])
  expect(JSON.parse(storage.items.get("model") ?? "{}")).toEqual({
    user: [{ ...key, visibility: "show", at: 7 }],
    recent: [key],
    variant: { "anthropic/sonnet": "default" },
  })
})

test("choices made in the console are taken over; the window's later one stays (#1203)", async () => {
  const storage = memoryStorage({ model: JSON.stringify({ user: [], recent: [], variant: {} }) })
  const prefs = createModelPreferences(() => storage, () => 5)
  await prefs.ready
  const own = { providerID: "a", modelID: "own" }
  const other = { providerID: "a", modelID: "other" }
  prefs.setVisibility(own, false)
  prefs.adopt([
    { ...own, visibility: "show", at: 4 },
    { ...other, visibility: "hide", at: 6 },
  ])
  expect(prefs.visibility(own)).toBe("hide")
  expect(prefs.visibility(other)).toBe("hide")
  const before = prefs.store.get()
  prefs.adopt([{ ...other, visibility: "hide", at: 6 }])
  expect(prefs.store.get()).toBe(before)
})

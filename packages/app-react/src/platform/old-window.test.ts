import { expect, test } from "bun:test"
import { dropOldWindow } from "./old-window"

test("what the former window kept is dropped, anything else stays", async () => {
  const kept = new Set(["workbox-precache-v2-http://127.0.0.1:4096/", "workbox-runtime-x", "ours"])
  await dropOldWindow({ keys: async () => [...kept], delete: async (name) => kept.delete(name) })
  expect([...kept]).toEqual(["ours"])
})

test("a page without a cache (plain http) is left alone", async () => {
  expect(await dropOldWindow(undefined)).toBeUndefined()
})

// Отметки видимости моделей на службе (#743): файл только владельцу, испорченный — пустой список.
import { expect, test } from "bun:test"
import { mkdtemp, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { mergePrefs, prefsFile, readPrefs, writePrefs } from "../../src/buff/model-prefs"

const fresh = async () => prefsFile(path.join(await mkdtemp(path.join(os.tmpdir(), "models-")), "config"))

test("the window's choices round-trip and stay the owner's", async () => {
  const file = await fresh()
  expect(await readPrefs(file)).toEqual({ user: [] })
  const user = [
    { providerID: "anthropic", modelID: "sonnet", visibility: "show" as const },
    { providerID: "openrouter", modelID: "x", visibility: "hide" as const },
  ]
  await writePrefs(file, { user })
  expect(await readPrefs(file)).toEqual({ user })
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700)
})

test("choices sent at the same time from the window and the console are all kept (#1203)", async () => {
  const file = await fresh()
  const hide = (modelID: string, at: number) => ({ providerID: "a", modelID, visibility: "hide" as const, at })
  expect(await Promise.all([1, 2, 3].map((n) => mergePrefs(file, { user: [hide(`m${n}`, n)] })))).toEqual([true, true, true])
  expect((await readPrefs(file)).user).toEqual([hide("m1", 1), hide("m2", 2), hide("m3", 3)])
  // The window's list without the console's choice does not drop it, and changes nothing.
  expect(await mergePrefs(file, { user: [hide("m1", 1)] })).toBe(false)
  expect((await readPrefs(file)).user).toHaveLength(3)
})

test("a broken file or a stray entry reads as no choice", async () => {
  const file = await fresh()
  await writePrefs(file, { user: [] })
  await writeFile(file, "{ not json")
  expect(await readPrefs(file)).toEqual({ user: [] })
  await writeFile(
    file,
    JSON.stringify({ user: [{ providerID: "a" }, { providerID: "a", modelID: "b", visibility: "show" }] }),
  )
  expect(await readPrefs(file)).toEqual({ user: [{ providerID: "a", modelID: "b", visibility: "show" }] })
})

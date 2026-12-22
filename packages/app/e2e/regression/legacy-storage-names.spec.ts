import { expect, test } from "../utils/test"
import { mockOpenCodeServer } from "../utils/mock-server"
import { expectAppVisible } from "../utils/waits"

// Buff (#1178): a version before the rename kept the window's state under upstream's names. After the
// update the draft tab, its text and the theme are still there, and nothing is left under those names.

const draftID = "draft_legacy_storage_names"
const directory = "C:/OpenCode/LegacyNames"
const server = `http://${process.env.PLAYWRIGHT_SERVER_HOST ?? "127.0.0.1"}:${process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"}`
const text = "a draft typed before the update"

test("keeps the draft and the theme stored by an earlier version", async ({ page }) => {
  await mockOpenCodeServer(page, {
    directory,
    project: {
      id: "proj_legacy_storage_names",
      worktree: directory,
      vcs: "git",
      name: "legacy-names",
      time: { created: 1700000000000, updated: 1700000000000 },
      sandboxes: [],
    },
    provider: { all: [], connected: [], default: {} },
    sessions: [],
    pageMessages: () => ({ items: [] }),
  })
  // A page of the same origin without the window: nothing holds the databases open there.
  await page.route("**/blank-for-storage", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>blank</title>" }),
  )
  await page.goto("/blank-for-storage")
  await page.evaluate(
    ({ directory, draftID, server }) => {
      localStorage.setItem(
        "buff.global.dat:server",
        JSON.stringify({
          projects: { local: [{ worktree: directory, expanded: true }] },
          lastProject: { local: directory },
        }),
      )
      localStorage.setItem(
        "buff.window.browser.dat:tabs",
        JSON.stringify([{ type: "draft", draftID, server, directory }]),
      )
    },
    { directory, draftID, server },
  )
  await page.goto(`/new-session?draftId=${draftID}`)
  const editor = page.locator('[data-component="composer-editor"]')
  await expectAppVisible(editor)
  await editor.click()
  await page.keyboard.type(text)
  await expect.poll(() => page.evaluate(storedDrafts, "buff-drafts")).toContain(text)

  // Put everything back the way the earlier version stored it.
  await page.goto("/blank-for-storage")
  await page.evaluate(storeUnderLegacyNames)
  expect(await page.evaluate(storedDrafts, "opencode-drafts")).toContain(text)

  await page.goto(`/new-session?draftId=${draftID}`)
  await expectAppVisible(editor)
  await expect(editor).toHaveText(text)
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark")
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("opencode")))).toEqual([])
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).map((database) => database.name)))
    .toEqual(["buff-drafts"])
})

async function storedDrafts(name: string) {
  const request = indexedDB.open(name)
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const documents = database.transaction("documents").objectStore("documents").getAll()
  const values = await new Promise<unknown[]>((resolve) => (documents.onsuccess = () => resolve(documents.result)))
  database.close()
  return values.join("\n")
}

async function storeUnderLegacyNames() {
  const legacy = (name: string) => name.replace(/^buff(?=\.(global|window|workspace|draft)\.|-color)/, "opencode")
  for (const key of Object.keys(localStorage)) {
    if (legacy(key) === key) continue
    localStorage.setItem(legacy(key), localStorage.getItem(key)!)
    localStorage.removeItem(key)
  }
  localStorage.removeItem("theme")
  localStorage.setItem("opencode-color-scheme", "dark")

  const open = (name: string) =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore("documents")
        request.result.createObjectStore("blobs")
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  const from = await open("buff-drafts")
  const to = await open("opencode-drafts")
  const read = from.transaction(["documents", "blobs"])
  const records = ["documents", "blobs"].map((name) => {
    const store = read.objectStore(name)
    return { name, keys: store.getAllKeys(), values: store.getAll() }
  })
  await new Promise((resolve) => (read.oncomplete = resolve))
  const write = to.transaction(["documents", "blobs"], "readwrite")
  for (const { name, keys, values } of records)
    keys.result.forEach((key, index) => write.objectStore(name).put(values.result[index], legacy(String(key))))
  await new Promise((resolve) => (write.oncomplete = resolve))
  from.close()
  to.close()
  await new Promise((resolve) => (indexedDB.deleteDatabase("buff-drafts").onsuccess = resolve))
}

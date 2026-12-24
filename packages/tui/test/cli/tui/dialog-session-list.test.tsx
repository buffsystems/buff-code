/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { InputRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { onMount } from "solid-js"
import { DialogSessionList } from "../../../src/component/dialog-session-list"
import { ConfigProvider } from "../../../src/config"
import { ArgsProvider } from "../../../src/context/args"
import { ClientProvider } from "../../../src/context/client"
import { DataProvider, useData } from "../../../src/context/data"
import { Keymap } from "../../../src/context/keymap"
import { LocalProvider } from "../../../src/context/local"
import { LocationProvider } from "../../../src/context/location"
import { PermissionProvider } from "../../../src/context/permission"
import { RouteProvider, useRoute } from "../../../src/context/route"
import { TuiAppProvider } from "../../../src/context/runtime"
import { SessionTabsProvider } from "../../../src/context/session-tabs"
import { StorageProvider, useStorage } from "../../../src/context/storage"
import { ThemeProvider } from "../../../src/context/theme"
import { DialogProvider, useDialog } from "../../../src/ui/dialog"
import { ToastProvider } from "../../../src/ui/toast"
import { createApi, createEventStream, createFetch, json } from "../../fixture/tui-client"
import { emptyThemeSource, tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"

test("scopes sessions to the active session location", async () => {
  const active = "/tmp/opencode/project-b"
  const events = createEventStream()
  const requestedProjects: string[] = []
  const calls = createFetch((url) => {
    if (url.pathname === "/api/location") {
      const directory = url.searchParams.get("location[directory]") ?? process.cwd()
      const project = directory === active ? "proj_b" : "proj_a"
      return json({ directory, project: { id: project, directory, canonical: directory } })
    }
    if (url.pathname !== "/api/session") return undefined
    // Family syncs list children by parentID; only project-scoped list requests matter here.
    const parentID = url.searchParams.get("parentID")
    if (parentID && parentID !== "null") return json({ data: [], cursor: {} })
    const project = url.searchParams.get("project") ?? ""
    requestedProjects.push(project)
    return json({
      data: [
        {
          id: project === "proj_b" ? "ses_b" : "ses_a",
          projectID: project,
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1, updated: 2 },
          title: project === "proj_b" ? "Project B session" : "Project A session",
          location: { directory: project === "proj_b" ? active : process.cwd() },
        },
      ],
      cursor: {},
    })
  }, events)
  const temporary = await tmpdir()
  let storage!: ReturnType<typeof useStorage>

  function Probe() {
    const data = useData()
    const dialog = useDialog()
    const route = useRoute()
    storage = useStorage()
    onMount(() => {
      data.session.remember({
        id: "ses_active",
        projectID: "proj_b",
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1, updated: 3 },
        title: "Active session",
        location: { directory: active },
      })
      route.navigate({ type: "session", sessionID: "ses_active" })
      dialog.replace(() => <DialogSessionList />)
    })
    return null
  }

  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state: temporary.path }}>
        <TuiAppProvider value={{ name: "test", version: "test", channel: "test" }}>
          <StorageProvider>
            <ArgsProvider>
              <ConfigProvider config={createTuiResolvedConfig()}>
                <Keymap.Provider>
                  <ToastProvider>
                    <RouteProvider>
                      <ClientProvider api={createApi(calls.fetch)}>
                        <PermissionProvider>
                          <DataProvider directory={process.cwd()}>
                            <LocationProvider>
                              <SessionTabsProvider>
                                <ThemeProvider mode="dark" source={emptyThemeSource}>
                                  <LocalProvider>
                                    <DialogProvider>
                                      <Probe />
                                    </DialogProvider>
                                  </LocalProvider>
                                </ThemeProvider>
                              </SessionTabsProvider>
                            </LocationProvider>
                          </DataProvider>
                        </PermissionProvider>
                      </ClientProvider>
                    </RouteProvider>
                  </ToastProvider>
                </Keymap.Provider>
              </ConfigProvider>
            </ArgsProvider>
          </StorageProvider>
        </TuiAppProvider>
      </TestTuiContexts>
    ),
    { width: 100, height: 30, kittyKeyboard: true },
  )
  app.renderer.start()

  try {
    const frame = await app.waitForFrame((value) => value.includes("Project B session"))
    expect(frame).not.toContain("Project A session")
    expect(requestedProjects.at(-1)).toBe("proj_b")
  } finally {
    app.renderer.destroy()
    await storage.flush()
    await temporary[Symbol.asyncDispose]()
  }
})

const HOUR = 60 * 60 * 1000
const chat = (id: string, title: string, updated: number) => ({
  id,
  projectID: "proj_a",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated },
  title,
  location: { directory: process.cwd() },
})

/** The list over a machine with marks; `pages` — what the list's first page answers. */
async function marked(marks: BuffSessionMarks.State) {
  const now = Date.now()
  const recent = [chat("ses_new", "Fresh news", now), chat("ses_mid", "Weekly menu", now - HOUR)]
  const old = [chat("ses_old", "Old plan", now - 90 * 24 * HOUR), chat("ses_far", "Far report", now - 80 * 24 * HOUR)]
  const state = { current: marks }
  const changes: BuffSessionMarks.Change[] = []
  const events = createEventStream()
  const calls = createFetch(async (url, request) => {
    const directory = process.cwd()
    if (url.pathname === "/api/location")
      return json({ directory, project: { id: "proj_a", directory, canonical: directory } })
    if (url.pathname.startsWith("/api/rpc/buff.session-marks/")) {
      if (url.pathname.endsWith("/change")) {
        const { input } = (await request.json()) as { input: BuffSessionMarks.Change }
        changes.push(input)
        state.current = BuffSessionMarks.apply(state.current, input)
      }
      return json({ output: state.current })
    }
    if (url.pathname === "/api/session") {
      const parentID = url.searchParams.get("parentID")
      return json({ data: parentID && parentID !== "null" ? [] : recent, cursor: {} })
    }
    const one = [...recent, ...old].find((item) => url.pathname === `/api/session/${item.id}`)
    return one ? json({ data: one }) : undefined
  }, events)
  const temporary = await tmpdir()
  let storage!: ReturnType<typeof useStorage>
  function Probe() {
    const dialog = useDialog()
    storage = useStorage()
    onMount(() => dialog.replace(() => <DialogSessionList />))
    return null
  }
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state: temporary.path }}>
        <TuiAppProvider value={{ name: "test", version: "test", channel: "test" }}>
          <StorageProvider>
            <ArgsProvider>
              <ConfigProvider config={createTuiResolvedConfig()}>
                <Keymap.Provider>
                  <ToastProvider>
                    <RouteProvider>
                      <ClientProvider api={createApi(calls.fetch)}>
                        <PermissionProvider>
                          <DataProvider directory={process.cwd()}>
                            <LocationProvider>
                              <SessionTabsProvider>
                                <ThemeProvider mode="dark" source={emptyThemeSource}>
                                  <LocalProvider>
                                    <DialogProvider>
                                      <Probe />
                                    </DialogProvider>
                                  </LocalProvider>
                                </ThemeProvider>
                              </SessionTabsProvider>
                            </LocationProvider>
                          </DataProvider>
                        </PermissionProvider>
                      </ClientProvider>
                    </RouteProvider>
                  </ToastProvider>
                </Keymap.Provider>
              </ConfigProvider>
            </ArgsProvider>
          </StorageProvider>
        </TuiAppProvider>
      </TestTuiContexts>
    ),
    { width: 110, height: 34, kittyKeyboard: true },
  )
  app.renderer.start()
  return {
    app,
    changes,
    [Symbol.asyncDispose]: async () => {
      app.renderer.destroy()
      await storage.flush()
      await temporary[Symbol.asyncDispose]()
    },
  }
}

test("a chat pinned long ago stands first though the list's page does not reach it", async () => {
  await using list = await marked({ ...BuffSessionMarks.EMPTY, pinned: ["ses_old"] })
  const frame = await list.app.waitForFrame((value) => value.includes("Old plan") && value.includes("Fresh news"))
  expect(frame.indexOf("Закреплённые")).toBeLessThan(frame.indexOf("Old plan"))
  expect(frame.indexOf("Old plan")).toBeLessThan(frame.indexOf("Fresh news"))
  expect(frame).not.toContain("Far report")
})

test("own icons stand before the names, and one icon leaves its chats alone", async () => {
  await using list = await marked({
    ...BuffSessionMarks.EMPTY,
    icons: {
      ses_mid: { type: "emoji", emoji: "🚀" },
      ses_far: { type: "emoji", emoji: "🚀" },
      ses_new: { type: "lucide", name: "Star", color: "pink" },
    },
  })
  await list.app.waitForFrame((value) => value.includes("🚀 Weekly menu") && value.includes("● Fresh news"))
  list.app.mockInput.pressKey("o", { meta: true })
  await list.app.waitForFrame((value) => value.includes("Найти по иконке") && value.includes("2 чата"))
  list.app.mockInput.pressEnter()
  const found = await list.app.waitForFrame((value) => value.includes("Far report"))
  expect(found).toContain("🚀 Weekly menu")
  expect(found).not.toContain("Fresh news")
})

test("an emoji is found by its word and becomes the chat's icon", async () => {
  await using list = await marked(BuffSessionMarks.EMPTY)
  await list.app.waitForFrame((value) => value.includes("Fresh news"))
  list.app.mockInput.pressKey("i", { meta: true })
  // The dialog focuses its input a moment after it is drawn: keys typed before that go nowhere.
  const ready = () => {
    const input = list.app.renderer.currentFocusedRenderable
    return input instanceof InputRenderable && input.placeholder === "Найти эмодзи"
  }
  await list.app.waitForFrame(
    (value) => value.includes("Иконка чата «Fresh news»") && value.includes("😀") && ready(),
    { maxPasses: 120 },
  )
  await list.app.mockInput.typeText("ракета")
  await list.app.waitForFrame((value) => value.includes("🚀") && !value.includes("😀"))
  list.app.mockInput.pressEnter()
  await list.app.waitForFrame((value) => value.includes("🚀 Fresh news"))
  expect(list.changes).toEqual([{ type: "icon", sessionID: "ses_new", icon: { type: "emoji", emoji: "🚀" } }])
})

// #1263: what was picked lately stands before the groups; an icon the console cannot pick is not there.
test("the emoji picked lately come first in the choice", async () => {
  await using list = await marked({
    ...BuffSessionMarks.EMPTY,
    recentIcons: [
      { type: "lucide", name: "Star", color: "pink" },
      { type: "emoji", emoji: "🚀" },
    ],
  })
  await list.app.waitForFrame((value) => value.includes("Fresh news"))
  list.app.mockInput.pressKey("i", { meta: true })
  const frame = await list.app.waitForFrame((value) => value.includes("Недавние") && value.includes("😀"), {
    maxPasses: 120,
  })
  expect(frame.indexOf("Недавние")).toBeLessThan(frame.indexOf("🚀"))
  expect(frame.indexOf("🚀")).toBeLessThan(frame.indexOf("😀"))
  expect(frame).not.toContain("Star")
})

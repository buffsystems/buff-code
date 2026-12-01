// #1049: on a cloud machine a chat outside projects works in a folder of its own, ~/chats/<day>-<id>,
// not in the whole home: its Files are that folder, and the machine's own rules keep the agent's
// file tools inside it. Such a folder is not a project to the person: its chats are «outside projects».
import { describe, expect, test } from "bun:test"
import { mkdtemp, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"
import { projectOfDirectory } from "../../src/buff/mobile/api-chats"

const record: DeviceRecord = {
  peer: "m",
  device: "web",
  dh: "x",
  display: "Browser",
  pairId: "P1",
  created: 1,
  login: "o",
  org: null,
}
const limits = { uploadMaxBytes: 1000, memoryMaxChars: 500, mcpServersMax: 3, importMaxBytes: 1000 }

async function setup(cloud = true) {
  const home = await mkdtemp(path.join(os.tmpdir(), "buff-1049-"))
  const chat = `${home}/chats/2026-12-01-abc123`
  const calls: Array<{ method: string; path: string; query?: Record<string, unknown>; body?: unknown }> = []
  const sessions = [
    { id: "s1", projectID: "home", title: "Old outside", time: { created: 1, updated: 9 } },
    { id: "s2", projectID: "p1", title: "In a project", time: { created: 2, updated: 8 } },
    { id: "s3", projectID: "c1", title: "In its folder", time: { created: 3, updated: 7 } },
  ]
  const call: Call = async (method, route, options) => {
    calls.push({ method, path: route, query: options?.query, body: options?.body })
    const at = options?.query?.["location[directory]"]
    if (route === "/api/location")
      return at === home
        ? { project: { id: "home", canonical: home } }
        : { project: { id: `c-${path.basename(String(at))}`, canonical: at } }
    if (route === "/api/project")
      return [
        { id: "home", canonical: home, time: { updated: 2 } },
        { id: "p1", canonical: `${home}/projects/shop`, name: "Shop", time: { updated: 3 } },
        { id: "c1", canonical: chat, time: { updated: 4 } },
      ]
    if (route === "/api/model") return { data: [{ id: "fast", modelID: "fast", providerID: "gw", name: "Balanced" }] }
    if (route === "/api/agent") return { data: [] }
    if (route === "/api/session" && method === "POST") return { data: { id: "new" } }
    if (route === "/api/session") {
      const wanted = options?.query?.project
      return { data: sessions.filter((x) => !wanted || x.projectID === wanted) }
    }
    if (route === "/api/session/active") return { data: {} }
    return { data: {} }
  }
  const api = mobileApi(call, undefined, { machine: { home, cloud, limits } })
  return { home, chat, calls, api }
}

describe("a cloud chat outside projects", () => {
  test("starts in a folder of its own under ~/chats, made for it", async () => {
    const { home, calls, api } = await setup()
    expect(await api.run(record, "session.new", { model: "gw/fast", prompt: "hi" })).toMatchObject({ ok: true })
    const made = calls.find((c) => c.method === "POST" && c.path === "/api/session")
    const directory = (made?.body as { location: { directory: string } }).location.directory
    expect(directory).toMatch(new RegExp(`^${home}/chats/\\d{4}-\\d{2}-\\d{2}-[a-z0-9]{6}$`))
    expect((await stat(directory)).isDirectory()).toBe(true)
  })

  test("two chats get two folders", async () => {
    const { calls, api } = await setup()
    await api.run(record, "session.new", { model: "gw/fast", prompt: "a" })
    await api.run(record, "session.new", { model: "gw/fast", prompt: "b" })
    const folders = calls
      .filter((c) => c.method === "POST" && c.path === "/api/session")
      .map((c) => (c.body as { location: { directory: string } }).location.directory)
    expect(new Set(folders).size).toBe(2)
  })

  test("the home named as a project (the phone names it so) is a chat outside projects too", async () => {
    const { home, calls, api } = await setup()
    await api.run(record, "session.new", { project: "home", model: "gw/fast", prompt: "hi" })
    const made = calls.find((c) => c.method === "POST" && c.path === "/api/session")
    expect((made?.body as { location: { directory: string } }).location.directory).toMatch(new RegExp(`^${home}/chats/`))
  })

  test("on one's own computer a chat outside projects stays in the home", async () => {
    const { home, calls, api } = await setup(false)
    await api.run(record, "session.new", { model: "gw/fast", prompt: "hi" })
    const made = calls.find((c) => c.method === "POST" && c.path === "/api/session")
    expect((made?.body as { location: unknown }).location).toEqual({ directory: home })
  })

  test("its folder is not a project: chats in it are outside projects, the projects list leaves it out", async () => {
    const { api } = await setup()
    const outside = (await api.run(record, "chats.list", { project: null })) as unknown as {
      chats: { id: string; project: string | null }[]
    }
    expect(outside.chats.map((c) => [c.id, c.project])).toEqual([
      ["s1", null],
      ["s3", null],
    ])
    const all = (await api.run(record, "chats.list", {})) as unknown as {
      chats: { id: string; project: string | null }[]
    }
    expect(all.chats.find((c) => c.id === "s3")?.project).toBeNull()
    const projects = (await api.run(record, "projects.list", {})) as unknown as { projects: { id: string }[] }
    expect(projects.projects.map((p) => p.id)).toEqual(["p1", "home"])
  })

  test("a chat taken out of a project goes to a folder of its own", async () => {
    const { home, calls, api } = await setup()
    await api.run(record, "session.move", { session: "s2", project: null })
    const moved = calls.find((c) => c.path === "/api/session/s2/move")
    expect((moved?.body as { directory: string }).directory).toMatch(new RegExp(`^${home}/chats/`))
  })

  test("a chat moved to the home named as a project goes to a folder of its own", async () => {
    const { home, calls, api } = await setup()
    await api.run(record, "session.move", { session: "s2", project: "home" })
    const moved = calls.find((c) => c.path === "/api/session/s2/move")
    expect((moved?.body as { directory: string }).directory).toMatch(new RegExp(`^${home}/chats/`))
  })

  test("a found chat in its folder is outside projects", () => {
    const home = { project: "home", directory: "/h" }
    const projects = [
      { id: "c1", canonical: "/h/chats/x" },
      { id: "p1", canonical: "/h/projects/shop" },
    ]
    expect(projectOfDirectory("/h/chats/x", home, projects, "/h/chats")).toBeNull()
    expect(projectOfDirectory("/h/projects/shop/src", home, projects, "/h/chats")).toBe("p1")
  })
})

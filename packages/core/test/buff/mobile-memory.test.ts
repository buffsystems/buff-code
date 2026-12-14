// Web client (#969): instructions (AGENTS.md) and memory notes of the account and of a project, as
// the client reads and changes them. The notes are the engine's typed memories (#1137); the client
// sees each as a note — the same wire shape as before. The fake `Call` answers the way the engine's
// buff.memory does; plugin/buff-memory.test.ts drives the same ops against the real engine.
import { describe, expect, test } from "bun:test"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

const record: DeviceRecord = {
  peer: "m",
  device: "web",
  dh: "x",
  display: "Browser",
  pairId: "P1",
  created: 1,
  login: "owner",
  org: null,
}
const HOME = "/home/user"
const SHOP = `${HOME}/projects/shop`
const CONFIG = `${HOME}/.config/buff`
const machine = {
  home: HOME,
  cloud: true,
  limits: { uploadMaxBytes: 1000, memoryMaxChars: 40, mcpServersMax: 3, importMaxBytes: 1000 },
}

const scope = (wanted: string, inProject: boolean) => (wanted === "project" && inProject ? "project" : "user")

function server() {
  const files = new Map<string, string>([[`${CONFIG}/AGENTS.md`, "Отвечай кратко\n"]])
  type Note = { id: string; text: string; at?: string; chat?: string; type?: string; name?: string; body?: string }
  const notes: Record<string, Note[]> = {
    account: [
      { id: "a1", text: "Любит таблицы", at: "2026-11-20T10:00:00.000Z", chat: "ses_1", type: "user", name: "tables" },
    ],
  }
  const over = new Set<string>()
  const off = new Set<string>()
  const calls: Array<{ path: string; directory?: unknown; input?: unknown }> = []
  const call: Call = async (method, route, o) => {
    const directory = o?.query?.["location[directory]"] as string | undefined
    const input = (o?.body as { input?: Record<string, any> } | undefined)?.input ?? {}
    if (route.startsWith("/api/rpc/")) calls.push({ path: route, directory, input })
    if (route === "/api/location") return { directory: HOME, project: { id: "home", directory: HOME, canonical: HOME } }
    if (route === "/api/project")
      return [
        { id: "home", canonical: HOME, time: { updated: 1 } },
        { id: "p1", canonical: SHOP, name: "Shop", time: { updated: 2 } },
      ]
    if (route === "/api/session" && method === "GET") return { data: [{ id: "s1" }] }
    if (route === "/api/rpc/buff.memory/list") {
      const inProject = directory !== HOME
      const row = (path: string, scope: string) => ({
        path,
        scope,
        exists: files.has(path),
        ...(files.has(path) ? { modified: 77 } : {}),
        enabled: !off.has(path),
      })
      return {
        output: {
          enabled: !off.has("*"),
          files: [
            row(`${CONFIG}/AGENTS.md`, "user"),
            row(`${directory}/AGENTS.md`, "project"),
            { ...row(`${CONFIG}/memory/MEMORY.md`, "user"), notes: true },
          ],
          notes: {
            account: { path: `${CONFIG}/memory/MEMORY.md`, enabled: !off.has(`${CONFIG}/memory/MEMORY.md`) },
            ...(inProject
              ? {
                  project: {
                    path: `/data/memory${directory}/MEMORY.md`,
                    enabled: !off.has(`/data/memory${directory}/MEMORY.md`),
                  },
                }
              : {}),
          },
        },
      }
    }
    if (route.startsWith("/api/rpc/buff.memory/note")) {
      const inProject = directory !== HOME
      const key = (scope: string) => (scope === "project" && inProject ? directory! : "account")
      const at = (notes[key(input.scope)] ??= [])
      const found = at.find((note) => note.id === input.id)
      if (route.endsWith("/notes")) {
        const shown = (k: string) => ({
          notes: notes[k] ?? [],
          ...(over.has(k) ? { over: true } : {}),
        })
        return { output: { account: shown("account"), ...(inProject ? { project: shown(directory!) } : {}) } }
      }
      if (route.endsWith("/noteAdd")) {
        const { scope: _, ...rest } = input
        const note = {
          id: `n${at.length + 1}`,
          type: scope(input.scope, inProject),
          name: "made-name",
          ...rest,
          text: input.text.trim(),
        }
        at.push(note)
        return { output: { note } }
      }
      if (!found) return { output: {} }
      if (route.endsWith("/noteEdit")) {
        const { scope: _, id: __, ...rest } = input
        Object.assign(found, rest)
      } else {
        at.splice(at.indexOf(found), 1)
      }
      return { output: { note: found } }
    }
    if (route === "/api/rpc/buff.memory/read") return { output: { text: files.get(input.path) ?? "" } }
    if (route === "/api/rpc/buff.memory/write") return (void files.set(input.path, input.text), { output: null })
    if (route === "/api/rpc/buff.memory/enable") {
      const key = input.path ?? "*"
      if (input.enabled) off.delete(key)
      else off.add(key)
      return { output: null }
    }
    if (route === "/api/rpc/buff.memory/useAccount") {
      const key = `acc:${directory}`
      if (input.on === false) off.add(key)
      if (input.on === true) off.delete(key)
      return { output: { on: !off.has(key) } }
    }
    return { data: {} }
  }
  const api = mobileApi(call, undefined, { machine })
  const run = (op: string, args: Record<string, unknown> = {}) =>
    api.run(record, op, { lang: "en", ...args }) as Promise<Record<string, any>>
  return { files, off, calls, run, notes, over }
}

describe("instructions", () => {
  test("the account's and a project's AGENTS.md are read and written — only those two files", async () => {
    const s = server()
    expect(await s.run("instructions.get", { scope: "account" })).toEqual({
      ok: true,
      text: "Отвечай кратко\n",
      modified: 77,
    })
    expect(await s.run("instructions.get", { scope: "project", project: "p1" })).toEqual({ ok: true, text: "" })
    expect(await s.run("instructions.set", { scope: "project", project: "p1", text: "Только HTML" })).toEqual({
      ok: true,
      text: "Только HTML",
      modified: 77,
    })
    expect(s.files.get(`${SHOP}/AGENTS.md`)).toBe("Только HTML")
    expect(s.calls.find((c) => c.path.endsWith("/write"))?.directory).toBe(SHOP)
    await expect(s.run("instructions.get", { scope: "project" })).rejects.toThrow("The field project is required")
    await expect(s.run("instructions.get", { scope: "other" })).rejects.toThrow("The scope is account or project")
    await expect(s.run("instructions.set", { scope: "project", project: "nope", text: "x" })).rejects.toThrow(
      "No such project on this machine",
    )
  })
})

describe("memory notes", () => {
  const a1 = { id: "a1", text: "Любит таблицы", at: "2026-11-20T10:00:00.000Z", chat: "ses_1" }

  test("list: the account's notes, and a project's with its switches; notes that do not fit a chat are marked", async () => {
    const s = server()
    const listed = await s.run("memory.list")
    expect(listed).toMatchObject({ ok: true, enabled: true, account: { enabled: true, notes: [a1] } })
    // Прежние поля заметки — на месте и те же; новые — необязательные добавки.
    expect(listed.account.notes[0]).toMatchObject(a1)
    expect(Object.keys(listed)).toEqual(["ok", "enabled", "account"])
    s.notes[SHOP] = [
      { id: "p1", text: "Цвет бренда оранжевый" },
      { id: "p2", text: "Цены в рублях" },
    ]
    s.over.add(SHOP)
    const project = (await s.run("memory.list", { project: "p1" })).project
    // The engine's detail of the limit is not passed on: the client of the main branch reads only `over`.
    expect(project).toEqual({ enabled: true, useAccount: true, over: true, notes: expect.any(Array) })
    expect(project.notes.map((n: { text: string }) => n.text)).toEqual(["Цвет бренда оранжевый", "Цены в рублях"])
    expect("over" in (await s.run("memory.list", { project: "p1" })).account).toBe(false)
  })

  test("add, edit and remove by id answer the scope's notes — a client that knows only `text` keeps working", async () => {
    const s = server()
    const added = await s.run("memory.note.add", { scope: "project", project: "p1", text: "  Цены в рублях " })
    expect(added.notes).toHaveLength(1)
    expect(added.notes[0]).toMatchObject({ text: "Цены в рублях" })
    expect(added.notes[0].id).toMatch(/^n/)
    expect(s.calls.findLast((c) => c.path.endsWith("/noteAdd"))).toMatchObject({
      directory: SHOP,
      input: { scope: "project", text: "Цены в рублях" },
    })
    const edited = await s.run("memory.note.edit", { scope: "account", id: "a1", text: "Любит списки" })
    expect(edited.notes).toEqual([{ ...a1, text: "Любит списки", type: "user", name: "tables" }])
    // Only the description goes to the engine: the memory's body stays as it was.
    expect(s.calls.findLast((c) => c.path.endsWith("/noteEdit"))?.input).toEqual({
      scope: "account",
      id: "a1",
      text: "Любит списки",
    })
    expect((await s.run("memory.note.remove", { scope: "account", id: "a1" })).notes).toEqual([])
    await expect(s.run("memory.note.remove", { scope: "account", id: "a1" })).rejects.toThrow("No such note")
    await expect(s.run("memory.note.edit", { scope: "account", id: "a1", text: "x" })).rejects.toThrow("No such note")
    await expect(s.run("memory.note.add", { scope: "account", text: " " })).rejects.toThrow(
      "The field text is required",
    )
  })

  test("switches: all memory, one scope's notes, and the account's notes inside a project", async () => {
    const s = server()
    await s.run("memory.enable", { enabled: false })
    expect((await s.run("memory.list")).enabled).toBe(false)
    await s.run("memory.enable", { enabled: true })
    await s.run("memory.enable", { scope: "account", enabled: false })
    expect((await s.run("memory.list")).account.enabled).toBe(false)
    await s.run("memory.enable", { scope: "project", project: "p1", enabled: false })
    await s.run("memory.useAccount", { project: "p1", on: false })
    expect((await s.run("memory.list", { project: "p1" })).project).toMatchObject({ enabled: false, useAccount: false })
    expect(s.calls.findLast((c) => c.path.endsWith("/useAccount"))?.directory).toBe(SHOP)
  })
})

describe("the project's home", () => {
  test("project.get tells the instructions and the standing state of memory in one answer", async () => {
    const s = server()
    s.files.set(`${SHOP}/AGENTS.md`, "Только HTML\n")
    s.notes[SHOP] = [
      { id: "p1", text: "a" },
      { id: "p2", text: "b" },
    ]
    expect(await s.run("project.get", { project: "p1" })).toEqual({
      ok: true,
      project: { id: "p1", name: "Shop", directory: SHOP },
      chats: 1,
      instructions: { text: "Только HTML\n", modified: 77 },
      memory: { enabled: true, useAccount: true, notes: 2 },
    })
  })
})

// #1137: a memory changed by a background pass reaches the phone and the web at once, and stays in the chat.

describe("the API of the main branch, nothing more", () => {
  test("the memory ops the clients of the main branch never had are refused by name", async () => {
    const s = server()
    for (const op of [
      "memory.note.restore",
      "memory.pause",
      "memory.imports",
      "memory.passes",
      "memory.settings",
      "memory.files",
      "memory.file.enable",
    ])
      await expect(s.run(op, { project: "p1", session: "ses_1" })).rejects.toThrow()
  })
})

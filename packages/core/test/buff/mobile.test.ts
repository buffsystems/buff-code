// Телефон для Buff Code (#639): ключ машины — только владельцу и один на все запуски; новая сессия
// с телефона — проект и модель только из списков машины; машина регистрируется на шлюзе без
// лицензии и отключённый телефон теряет пару на шлюзе.
import { describe, expect, spyOn, test } from "bun:test"
import { Schema } from "effect"
import { PromptInput } from "@opencode/schema/prompt-input"
import { mkdtemp, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  b64u,
  generateIdentity,
  openPush,
  RefusalError,
  RelayHost,
  type DeviceRecord,
  type RelayConn,
  type SealedPush,
} from "@buff/mobile-protocol"
import { MobileAgent } from "../../src/buff/mobile/agent"
import { mobileApi, BuffMobileText, sessionOrigin, type Call } from "../../src/buff/mobile/api"
import { fileStore } from "../../src/buff/mobile/store"
import { inLanguage } from "../../src/buff/mobile/refusal"
import { phoneCommand } from "../../src/buff/share/phone"
import type { ShareLinks } from "../../src/buff/share/links"

const record: DeviceRecord = {
  peer: "m",
  device: "phone",
  dh: "x",
  display: "Pixel",
  pairId: "P1",
  created: 1,
  login: "owner",
  org: null,
}

/** A project's folder with these files in it. */
async function projectWith(files: Record<string, Uint8Array>): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "mobile-"))
  await Promise.all(Object.entries(files).map(([name, bytes]) => writeFile(path.join(folder, name), bytes)))
  return folder
}

describe("store", () => {
  test("the key is kept for the owner only and stays the same", async () => {
    const dir = path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "mobile")
    const a = await fileStore(dir).identity()
    const b = await fileStore(dir).identity()
    expect(a.id).toBe(b.id)
    expect((await stat(path.join(dir, "identity.json"))).mode & 0o777).toBe(0o600)
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
  })

  test("a revoked phone stays recorded but no longer counts", async () => {
    const store = fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m"))
    await store.saveDevice(record)
    expect((await store.revoke("phone", 5))?.pairId).toBe("P1")
    expect((await store.device("phone"))?.revoked).toBe(5)
    expect(await store.revoke("phone", 6)).toBeNull()
  })
})

describe("api", () => {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const call: Call = async (method, route, options) => {
    calls.push({ method, path: route, body: options?.body })
    if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
    if (route === "/api/model")
      return { location: {}, data: [{ id: "m", modelID: "sonnet", providerID: "anthropic", name: "Sonnet" }] }
    if (route === "/api/session" && method === "POST") return { data: { id: "s1" } }
    if (route === "/api/session")
      return {
        data: [
          { id: "a", projectID: "p1", title: "Из окна", time: { created: 1, updated: 3 } },
          {
            id: "b",
            projectID: "p1",
            title: "С телефона",
            time: { created: 1, updated: 2 },
            metadata: { origin: "phone" },
          },
          { id: "c", parentID: "a", projectID: "p1", time: { created: 1, updated: 2 } },
          { id: "d", projectID: "p1", time: { created: 1, updated: 2, archived: 5 } },
        ],
      }
    if (route === "/api/session/active") return { data: { b: {} } }
    if (route === "/api/session/b/message")
      return { data: [{ id: "m1", type: "assistant", content: [{ type: "text", text: "x".repeat(5000) }] }] }
    if (route === "/api/session/b/permission")
      return { data: [{ id: "perm", action: "bash", resources: ["rm -rf build"] }] }
    if (route === "/api/session/b/form") return { data: [] }
    return { data: {} }
  }
  // A refusal of an unknown model or agent is tested without the wait for a catalogue that settles (#1080).
  const api = mobileApi(call, undefined, { namedMs: 0 })

  test("projects and models come from the machine", async () => {
    expect(await api.run(record, "projects.list", {})).toEqual({
      ok: true,
      projects: [{ id: "p1", name: "shop", directory: "/work/shop", updated: 2, sessions: 2 }],
    })
    expect((await api.run(record, "models.list", { project: "p1" })).models).toEqual([
      { id: "anthropic/sonnet", name: "Sonnet", provider: "anthropic" },
    ])
  })

  test("a chat Claude Code runs takes no agent from the phone (#1174)", async () => {
    const posted: string[] = []
    const claude = mobileApi(async (method, route, options) => {
      if (method === "GET" && route === "/api/session/s")
        return { data: { id: "s", model: { id: "sonnet", providerID: "claude-code" } } }
      if (method === "POST") posted.push(route)
      return call(method, route, options)
    })
    await expect(claude.run(record, "session.agent", { session: "s", agent: "plan", lang: "ru" })).rejects.toThrow(
      "нет агентов и режимов работы",
    )
    expect(posted).toEqual([])
  })

  test("Claude Code's models say how they run, in the phone's language (#1174)", async () => {
    let signedOut = false
    const claude = mobileApi(async (method, route, options) => {
      if (route === "/api/model")
        return {
          location: {},
          data: [
            { id: "sonnet", providerID: "claude-code", name: "Sonnet" },
            { id: "m", providerID: "own", name: "Mine" },
          ],
        }
      if (route === "/api/provider") return { data: [{ id: "claude-code", name: "Claude Code" }] }
      if (route === "/api/rpc/buff.claude-code/status")
        return { output: { state: signedOut ? "signed-out" : "signed-in", windows: [], apiKey: false } }
      return call(method, route, options)
    })
    expect((await claude.run(record, "models.list", { project: "p1", lang: "ru" })).models).toEqual([
      {
        id: "claude-code/sonnet",
        name: "Sonnet",
        provider: "claude-code",
        hint: "Claude Code · через CLI",
        works: ["work"],
      },
      { id: "own/m", name: "Mine", provider: "own" },
    ])
    signedOut = true
    expect((await claude.run(record, "models.list", { project: "p1", lang: "ru" })).models).toMatchObject([
      { hint: "Claude Code · вход не выполнен" },
      {},
    ])
    signedOut = false
    expect((await claude.run(record, "models.list", { project: "p1", lang: "en" })).models).toMatchObject([
      { hint: "Claude Code · through the CLI" },
      {},
    ])
  })

  test("a model's window goes to the phone only when somebody named it (#898)", async () => {
    const sized = mobileApi(async (method, route, options) => {
      if (route === "/api/model")
        return {
          location: {},
          data: [
            { id: "big", providerID: "own", name: "Big", limit: { context: 1_000_000, output: 32_000 } },
            { id: "bare", providerID: "own", name: "Bare", limit: { context: 200_000, output: 32_000, assumed: true } },
          ],
        }
      return call(method, route, options)
    })
    expect((await sized.run(record, "models.list", { project: "p1" })).models).toEqual([
      { id: "own/big", name: "Big", provider: "own", context: 1_000_000 },
      { id: "own/bare", name: "Bare", provider: "own" },
    ])
  })

  test("a new session takes a project and a model from the lists only", async () => {
    await expect(api.run(record, "session.new", { project: "/etc", model: "anthropic/sonnet" })).rejects.toBeInstanceOf(
      RefusalError,
    )
    await expect(api.run(record, "session.new", { project: "p1", model: "other/x" })).rejects.toBeInstanceOf(
      RefusalError,
    )
    calls.length = 0
    expect(
      await api.run(record, "session.new", {
        project: "p1",
        model: "anthropic/sonnet",
        prompt: "Привет",
        mode: "edit",
        plan: true,
      }),
    ).toEqual({ ok: true, session: { id: "s1" } })
    const body = calls.find((c) => c.path === "/api/session" && c.method === "POST")?.body as Record<string, unknown>
    expect(body.model).toEqual({ id: "sonnet", providerID: "anthropic" })
    expect(body.location).toEqual({ directory: "/work/shop" })
    expect(body.metadata).toEqual({ origin: "phone", device: "Pixel" })
    expect(body.agent).toBe("plan")
    expect(Array.isArray(body.permissions)).toBe(true)
    expect(calls.at(-1)).toEqual({
      method: "POST",
      path: "/api/session/s1/prompt",
      body: { text: "Привет", metadata: { source: "phone" } },
    })
  })

  // #759: the phone picks how long the model thinks — the model's variants, as the window does.
  describe("the model's thinking mode (#759)", () => {
    const sent: { method: string; path: string; body?: unknown }[] = []
    const thinking = mobileApi(async (method, route, options) => {
      sent.push({ method, path: route, body: options?.body })
      if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
      if (route === "/api/model")
        return {
          data: [
            {
              id: "ds",
              modelID: "deepseek-v4",
              providerID: "litellm",
              name: "DeepSeek",
              variants: [{ id: "low" }, { id: "high" }, { id: "max" }],
            },
            { id: "glm", modelID: "glm-5", providerID: "litellm", name: "GLM", variants: [{ id: "high" }] },
            { id: "plain", modelID: "plain", providerID: "litellm", name: "Plain", variants: [] },
          ],
        }
      if (route === "/api/model/default") return { data: undefined }
      if (route === "/api/session" && method === "POST") return { data: { id: "s1" } }
      if (route === "/api/session") return { data: [] }
      if (route === "/api/session/s1")
        return {
          data: {
            id: "s1",
            location: { directory: "/work/shop" },
            model: { id: "deepseek-v4", providerID: "litellm", variant: "high" },
          },
        }
      return { data: null }
    })

    test("models.list names each model's variants", async () => {
      const got = (await thinking.run(record, "models.list", { project: "p1" })).models as Record<string, unknown>[]
      expect(got.map((m) => m.variants)).toEqual([["low", "high", "max"], ["high"], undefined])
    })

    test("a new session takes the variant; default means none", async () => {
      sent.length = 0
      await thinking.run(record, "session.new", { project: "p1", model: "litellm/deepseek-v4", variant: "max" })
      const body = sent.find((c) => c.path === "/api/session" && c.method === "POST")?.body as { model?: unknown }
      expect(body.model).toEqual({ id: "deepseek-v4", providerID: "litellm", variant: "max" })
      sent.length = 0
      await thinking.run(record, "session.new", { project: "p1", model: "litellm/deepseek-v4", variant: "default" })
      const plain = sent.find((c) => c.path === "/api/session" && c.method === "POST")?.body as { model?: unknown }
      expect(plain.model).toEqual({ id: "deepseek-v4", providerID: "litellm" })
    })

    // Режимы ИИ (#835, эпик #783): окно контекста сессии — с телефона, как режим размышлений.
    test("session.context caps the session's window; 0 — the model's whole window", async () => {
      sent.length = 0
      await thinking.run(record, "session.context", { session: "s1", context: 200000 })
      expect(sent.at(-1)).toEqual({
        method: "POST",
        path: "/api/session/s1/context-limit",
        body: { limit: { context: 200000 } },
      })
      sent.length = 0
      await thinking.run(record, "session.context", { session: "s1", context: 0 })
      expect(sent.at(-1)).toEqual({ method: "POST", path: "/api/session/s1/context-limit", body: { limit: null } })
    })

    test("a new session takes the context cap in its create body", async () => {
      sent.length = 0
      await thinking.run(record, "session.new", { project: "p1", model: "litellm/deepseek-v4", context: 64000 })
      const body = sent.find((c) => c.path === "/api/session" && c.method === "POST")?.body as { limit?: unknown }
      expect(body.limit).toEqual({ context: 64000 })
      sent.length = 0
      await thinking.run(record, "session.new", { project: "p1", model: "litellm/deepseek-v4" })
      const plain = sent.find((c) => c.path === "/api/session" && c.method === "POST")?.body as { limit?: unknown }
      expect(plain.limit).toBeUndefined()
    })

    test("a model switch keeps the variant the new model has, the window's one too", async () => {
      const switched = async (args: Record<string, unknown>) => {
        sent.length = 0
        await thinking.run(record, "session.model", { session: "s1", ...args })
        return (sent.find((c) => c.path === "/api/session/s1/model")?.body as { model?: unknown }).model
      }
      // No variant named: the session's «high» stays — GLM has it too.
      expect(await switched({ model: "litellm/glm-5" })).toEqual({
        id: "glm-5",
        providerID: "litellm",
        variant: "high",
      })
      // The new model has no such variant: none.
      expect(await switched({ model: "litellm/plain" })).toEqual({ id: "plain", providerID: "litellm" })
      // A variant named: that one; «default» — none.
      expect(await switched({ model: "litellm/deepseek-v4", variant: "low" })).toEqual({
        id: "deepseek-v4",
        providerID: "litellm",
        variant: "low",
      })
      expect(await switched({ model: "litellm/deepseek-v4", variant: "default" })).toEqual({
        id: "deepseek-v4",
        providerID: "litellm",
      })
    })
  })

  test("an empty first snapshot of a fresh directory is asked again until it settles (#739)", async () => {
    let asked = { model: 0, agent: 0 }
    const api = mobileApi(async (method, route) => {
      if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
      if (route === "/api/model")
        return {
          data: ++asked.model < 3 ? [] : [{ id: "m", modelID: "sonnet", providerID: "anthropic", name: "Sonnet" }],
        }
      if (route === "/api/model/default") return { data: undefined }
      if (route === "/api/agent")
        return { data: ++asked.agent < 2 ? [] : [{ id: "build", name: "build", mode: "primary", hidden: false }] }
      if (route === "/api/session") return { data: [] }
      return { data: null }
    })
    const record = {
      peer: "m",
      device: "phone",
      dh: "d",
      display: "Pixel",
      pairId: "p",
      created: 1,
      login: "u",
      org: null,
    }
    expect((await api.run(record, "models.list", { project: "p1" })).models).toEqual([
      { id: "anthropic/sonnet", name: "Sonnet", provider: "anthropic" },
    ])
    expect(asked.model).toBe(3)
    expect((await api.run(record, "agents.list", { project: "p1" })).agents).toEqual([{ id: "build" }])
    expect(asked.agent).toBe(2)
  })

  describe("a new session starts where the last one left off (#706)", () => {
    const pick = (last: Record<string, unknown> | undefined) =>
      mobileApi(async (method, route) => {
        if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
        if (route === "/api/model")
          return {
            data: [
              { id: "m", modelID: "sonnet", providerID: "anthropic", name: "Sonnet" },
              { id: "n", modelID: "flash", providerID: "openrouter", name: "Flash" },
            ],
          }
        if (route === "/api/model/default")
          return { data: { id: "n", modelID: "flash", providerID: "openrouter", name: "Flash" } }
        if (route === "/api/agent")
          return {
            data: [
              { id: "build", name: "build", mode: "primary", hidden: false, description: "Пишет код" },
              { id: "plan", name: "plan", mode: "primary", hidden: false },
              { id: "review", name: "review", mode: "all", hidden: false },
              { id: "explore", name: "explore", mode: "subagent", hidden: false },
              { id: "title", name: "title", mode: "primary", hidden: true },
            ],
          }
        if (route === "/api/session" && method === "GET")
          return {
            data: [
              {
                id: "child",
                parentID: "x",
                projectID: "p1",
                model: { id: "gone", providerID: "x" },
                time: { created: 1, updated: 9 },
              },
              ...(last ? [{ id: "last", projectID: "p1", time: { created: 1, updated: 5 }, ...last }] : []),
            ],
          }
        return { data: {} }
      })

    test("the model of the project's last session comes first", async () => {
      const api = pick({ model: { id: "sonnet", providerID: "anthropic" }, agent: "review" })
      expect((await api.run(record, "models.list", { project: "p1" })).default).toBe("anthropic/sonnet")
      expect((await api.run(record, "agents.list", { project: "p1" })).default).toBe("review")
    })

    test("without a last session, or with its model gone, the machine's default", async () => {
      expect((await pick(undefined).run(record, "models.list", { project: "p1" })).default).toBe("openrouter/flash")
      const gone = pick({ model: { id: "old", providerID: "anthropic" }, agent: "plan" })
      expect((await gone.run(record, "models.list", { project: "p1" })).default).toBe("openrouter/flash")
      expect((await gone.run(record, "agents.list", { project: "p1" })).default).toBe("build")
    })

    test("agents: the ones a person starts, without plan (its own mark), subagents and hidden", async () => {
      expect((await pick(undefined).run(record, "agents.list", { project: "p1" })).agents).toEqual([
        { id: "build", description: "Пишет код" },
        { id: "review" },
      ])
    })

    test("works: the machine's work modes — plan while the engine has the plan agent, setup with the setup agent (#1074)", async () => {
      expect((await pick(undefined).run(record, "agents.list", { project: "p1" })).works).toEqual(["work", "plan"])
      const offered = (list: Array<Record<string, unknown>>) =>
        mobileApi(async (method, route) => {
          if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
          if (route === "/api/agent") return { data: list }
          if (route === "/api/session") return { data: [] }
          return { data: {} }
        }).run(record, "agents.list", { project: "p1" })
      const build = { id: "build", name: "build", mode: "primary", hidden: false }
      expect((await offered([build])).works).toEqual(["work"])
      expect(
        (await offered([build, { id: "setup", name: "Setup", mode: "primary", hidden: false }])).works,
      ).toEqual(["work", "setup"])
    })
  })

  test("a new session takes an agent from the list; the plan mark wins", async () => {
    const sent: Array<Record<string, unknown>> = []
    const api = mobileApi(async (method, route, options) => {
      if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
      if (route === "/api/model")
        return { data: [{ id: "m", modelID: "sonnet", providerID: "anthropic", name: "Sonnet" }] }
      if (route === "/api/agent") return { data: [{ id: "review", name: "review", mode: "all", hidden: false }] }
      if (route === "/api/session" && method === "POST") {
        sent.push(options?.body as Record<string, unknown>)
        return { data: { id: "s1" } }
      }
      return { data: {} }
    }, undefined, { namedMs: 0 })
    const base = { project: "p1", model: "anthropic/sonnet" }
    await api.run(record, "session.new", { ...base, agent: "review" })
    await api.run(record, "session.new", { ...base, agent: "review", plan: true })
    await api.run(record, "session.new", base)
    expect(sent.map((b) => b.agent)).toEqual(["review", "plan", undefined])
    await expect(api.run(record, "session.new", { ...base, agent: "explore" })).rejects.toBeInstanceOf(RefusalError)
  })

  test("a session's MCP servers where it runs, connected or not (#861)", async () => {
    const asked: Array<Record<string, unknown> | undefined> = []
    const api = mobileApi(async (_method, route, options) => {
      if (route === "/api/session/s1") return { data: { location: { directory: "/work/shop" } } }
      if (route === "/api/mcp") {
        asked.push(options?.query)
        return {
          data: [
            { name: "buff", status: { status: "connected" } },
            { name: "repos", status: { status: "failed", error: "boom" } },
          ],
        }
      }
      return { data: {} }
    })
    expect(await api.run(record, "mcp.list", { session: "s1" })).toEqual({
      ok: true,
      servers: [
        { name: "buff", ok: true },
        { name: "repos", ok: false },
      ],
    })
    expect(asked).toEqual([{ "location[directory]": "/work/shop" }])
  })

  test("where a session was begun: the phone, the console (TUI), else the window (#861)", () => {
    expect(sessionOrigin("phone")).toBe("phone")
    expect(sessionOrigin("console")).toBe("console")
    expect(sessionOrigin(undefined)).toBe("window")
    expect(sessionOrigin("desktop")).toBe("window")
  })

  test("a project's sessions as the window lists them: no subagents, no archive, where begun, running", async () => {
    expect(await api.run(record, "sessions.list", { project: "p1" })).toEqual({
      ok: true,
      sessions: [
        { id: "a", title: "Из окна", created: 1, updated: 3, origin: "window", running: false },
        { id: "b", title: "С телефона", created: 1, updated: 2, origin: "phone", running: true },
      ],
    })
  })

  // #922: телефон держит наверху «Недавних» и ждущие человека — разрешение или вопрос, в том числе её
  // сабагента; спрашивается каталог проекта.
  test("a session waiting for the person — a permission or a question, its subagent's too — says so", async () => {
    const asked: string[] = []
    const waiting = mobileApi(async (method, route, options) => {
      if (route === "/api/permission/request" || route === "/api/form")
        asked.push(`${route} ${String(options?.query?.["location[directory]"])}`)
      if (route === "/api/permission/request") return { data: [{ id: "perm", sessionID: "c" }] }
      if (route === "/api/form")
        return {
          data: [
            { id: "f", sessionID: "b" },
            { id: "g", sessionID: "global" },
          ],
        }
      return call(method, route, options)
    })
    const listed = (await waiting.run(record, "sessions.list", { project: "p1" })) as unknown as {
      sessions: { id: string; waiting?: boolean }[]
    }
    expect(listed.sessions.map((s) => [s.id, s.waiting ?? false])).toEqual([
      ["a", true],
      ["b", true],
    ])
    expect(asked.toSorted()).toEqual(["/api/form /work/shop", "/api/permission/request /work/shop"])
  })

  test("watching a session answers its state now: running, what waits, the last messages whole", async () => {
    const watched: string[] = []
    const watchingApi = mobileApi(call, {
      watch: (device, session) => void watched.push(`${device}:${session}`),
      unwatch: () => {},
    })
    const got = (await watchingApi.run(record, "session.watch", { session: "b" })) as Record<string, unknown>
    expect(watched).toEqual(["phone:b"])
    expect(got.running).toBe(true)
    expect(got.permissions).toEqual([{ id: "perm", action: "bash", resources: ["rm -rf build"] }])
    const text = (got.messages as { content: { text: string }[] }[])[0]!.content[0]!.text
    // #937: the answer's text is not cut for the phone.
    expect(text.length).toBe(5000)
  })

  // #711: the session's goal rides along with its state, so the phone shows the goal bar.
  test("the state carries the session's goal for the bar", async () => {
    const goal = { text: "Все тесты зелёные", status: "active", iteration: 2, started: 1, updated: 2 }
    const seen: string[] = []
    const withGoal = mobileApi(async (method, route, options) => {
      seen.push(`${method} ${route}`)
      if (route === "/api/session/g") return { data: { location: { directory: "/w" } } }
      if (route === "/api/rpc/buff.goal/get") {
        expect((options?.body as { input?: { session?: string } })?.input?.session).toBe("g")
        return { output: { goal } }
      }
      if (route === "/api/session/active") return { data: {} }
      return { data: [] }
    })
    const got = (await withGoal.run(record, "session.state", { session: "g" })) as Record<string, unknown>
    expect(got.goal).toEqual(goal)
    expect(seen).toContain("POST /api/rpc/buff.goal/get")
    // No goal set: the bar is absent, not an error.
    const noGoal = mobileApi(async (method, route) =>
      route === "/api/session/g"
        ? { data: { location: { directory: "/w" } } }
        : route === "/api/rpc/buff.goal/get"
          ? { output: {} }
          : { data: [] },
    )
    expect(((await noGoal.run(record, "session.state", { session: "g" })) as Record<string, unknown>).goal).toBeNull()
  })

  // #753: a subagent's session names its parent — the phone opens it read-only — and its title.
  test("session.state carries the session's parent and title", async () => {
    const child = mobileApi(async (method, route) =>
      route === "/api/session/c"
        ? { data: { id: "c", parentID: "root", title: "Найти шрифты", location: { directory: "/w" } } }
        : route === "/api/rpc/buff.goal/get"
          ? { output: {} }
          : { data: [] },
    )
    const got = (await child.run(record, "session.state", { session: "c" })) as Record<string, unknown>
    expect(got.parent).toBe("root")
    expect(got.title).toBe("Найти шрифты")
    const root = mobileApi(async (method, route) =>
      route === "/api/session/g"
        ? { data: { id: "g", location: { directory: "/w" } } }
        : route === "/api/rpc/buff.goal/get"
          ? { output: {} }
          : { data: [] },
    )
    const top = (await root.run(record, "session.state", { session: "g" })) as Record<string, unknown>
    expect(top.parent).toBeNull()
    expect(top.title).toBe("")
  })

  // #1145: the phone and the web warn before a mode switch in a long chat; the machine tells them
  // whether the chat is long, by the last answer and the threshold in its settings.
  test("session.state marks a long chat by the last answer and the configured threshold", async () => {
    const answer = (cacheRead: number) => ({
      type: "assistant",
      time: { created: 1, completed: 2 },
      tokens: { input: 1000, output: 500, reasoning: 0, cache: { read: cacheRead, write: 0 } },
    })
    const stateOf = async (messages: unknown[], experimental: Record<string, unknown> = {}) =>
      (await mobileApi(async (method, route) => {
        if (route === "/api/session/s") return { data: { id: "s", location: { directory: "/w" } } }
        if (route === "/api/rpc/buff.goal/get") return { output: {} }
        if (route === "/api/session/s/message") return { data: messages }
        if (route === "/api/config") return { data: [{ type: "document", info: { experimental } }] }
        return { data: [] }
      }).run(record, "session.state", { session: "s" })) as Record<string, unknown>
    expect((await stateOf([answer(150_000), { type: "user", text: "next" }])).longChat).toBe(true)
    expect((await stateOf([answer(50_000)])).longChat).toBeUndefined()
    expect((await stateOf([answer(50_000)], { long_chat_tokens: 40_000 })).longChat).toBe(true)
    expect((await stateOf([answer(150_000)], { long_chat_warnings: false })).longChat).toBeUndefined()
    expect((await stateOf([])).longChat).toBeUndefined()
  })

  // #760: the phone shows the session's permission mode, the one set in the window too.
  test("session.state carries the session's permission mode and the plan mark", async () => {
    const stateOf = async (info: Record<string, unknown>) =>
      (await mobileApi(async (method, route) =>
        route === "/api/session/s"
          ? { data: { id: "s", location: { directory: "/w" }, ...info } }
          : route === "/api/rpc/buff.goal/get"
            ? { output: {} }
            : { data: [] },
      ).run(record, "session.state", { session: "s" })) as Record<string, unknown>
    const shell = { action: "shell", resource: "*", effect: "ask" }
    const edit = { action: "edit", resource: "*", effect: "ask" }
    expect(await stateOf({ permissions: [edit, shell] })).toMatchObject({ mode: "ask", plan: false })
    expect(await stateOf({ permissions: [shell] })).toMatchObject({ mode: "edit", plan: false })
    expect(await stateOf({ permissions: [] })).toMatchObject({ mode: "full", plan: false })
    expect(await stateOf({ permissions: [shell], agent: "plan" })).toMatchObject({ mode: "ask", plan: true })
    expect(await stateOf({ permissions: [{ action: "webfetch", resource: "*", effect: "deny" }] })).toMatchObject({
      mode: "custom",
    })
  })

  // #761: the phone opens a compaction's summary for the model whole, not clipped like the timeline.
  test("session.compaction hands the summary whole", async () => {
    const long = "итог ".repeat(2_000)
    const seen: string[] = []
    const api = mobileApi(async (method, route) => {
      seen.push(`${method} ${route}`)
      if (route === "/api/session/s/message/c1")
        return {
          data: { type: "compaction", id: "c1", status: "completed", reason: "auto", summary: long, recent: "x" },
        }
      if (route === "/api/session/s/message/u1") return { data: { type: "user", id: "u1", text: "hi" } }
      return { data: [] }
    })
    const got = (await api.run(record, "session.compaction", { session: "s", message: "c1" })) as Record<
      string,
      unknown
    >
    expect(got).toMatchObject({ status: "completed", summary: long })
    expect(seen).toContain("GET /api/session/s/message/c1")
    await expect(api.run(record, "session.compaction", { session: "s", message: "u1" })).rejects.toThrow()
  })

  // #937: what is written to be read — the model's answer, its reasoning, the person's message —
  // reaches the phone whole, whatever its length: a cut answer is a cap, and caps are not allowed.
  // Only a tool's output, megabytes at times and folded on the phone, comes cut and says so (#903):
  // the phone asks for the message whole when the card is opened.
  test("text reaches the phone whole; only a tool's output is cut, and marked", async () => {
    const long = "вывод ".repeat(2_000)
    const api = mobileApi(async (method, route) => {
      if (route === "/api/session/s/message")
        return {
          data: [
            {
              type: "assistant",
              id: "m1",
              content: [
                { type: "reasoning", text: long },
                { type: "text", text: long },
                {
                  type: "tool",
                  id: "t1",
                  name: "execute",
                  state: { status: "completed", input: { code: "x" }, content: [{ type: "text", text: long }] },
                },
              ],
            },
            { type: "user", id: "u1", text: long },
            { type: "assistant", id: "m2", content: [{ type: "text", text: long }] },
          ],
        }
      return { data: [] }
    })
    const got = (await api.run(record, "session.messages", { session: "s" })) as unknown as {
      data: Record<string, unknown>[]
    }
    const [assistant, user, plain] = got.data
    const [reasoning, text, tool] = assistant!.content as Record<string, unknown>[]
    expect(reasoning).toEqual({ type: "reasoning", text: long })
    expect(text).toEqual({ type: "text", text: long })
    expect(tool!.clipped).toBe(true)
    expect(JSON.stringify(tool).length).toBeLessThan(long.length)
    // The message is marked for its tool, so the phone knows there is more to ask for.
    expect(assistant!.clipped).toBe(true)
    expect(user).toEqual({ type: "user", id: "u1", text: long })
    expect(plain).toEqual({ type: "assistant", id: "m2", content: [{ type: "text", text: long }] })
  })

  // #1078: a file the person attached rides in its message as base64 — megabytes, sent again on
  // every (re)connect, so a slow link never caught up and the chat reconnected in a loop. The
  // timeline names the file (name, type, size) without its bytes and says they are held back; the
  // client asks for the message whole (session.message) when it shows or opens the file.
  test("an attached file comes without its bytes, named and sized; the whole message has them", async () => {
    const data = Buffer.from("x".repeat(30_000)).toString("base64")
    const user = {
      type: "user",
      id: "u1",
      text: "Сверь отчёт",
      files: [
        { mime: "application/pdf", name: "отчёт.pdf", data },
        { mime: "image/png", name: "схема.png", data: "iVBORw0KGgo=" },
        { mention: true, mime: "text/plain", name: "a.ts" },
      ],
    }
    const api = mobileApi(async (method, route) => {
      if (route === "/api/session/s/message") return { data: [user] }
      if (route === "/api/session/s/message/u1") return { data: user }
      return { data: [] }
    })
    const got = (await api.run(record, "session.messages", { session: "s" })) as unknown as {
      data: { files: Record<string, unknown>[] }[]
    }
    const [pdf, png, mention] = got.data[0]!.files
    expect(pdf).toEqual({ mime: "application/pdf", name: "отчёт.pdf", size: 30_000, withheld: true })
    expect(png).toEqual({ mime: "image/png", name: "схема.png", size: 8, withheld: true })
    expect(mention).toEqual({ mention: true, mime: "text/plain", name: "a.ts" })
    expect(JSON.stringify(got).length).toBeLessThan(1_000)
    const whole = (await api.run(record, "session.message", { session: "s", message: "u1" })) as unknown as {
      message: { files: { data?: string }[] }
    }
    expect(whole.message.files[0]!.data).toBe(data)
  })

  // #937: a change is read line by line — a patch cut in the middle is not the change.
  test("changes reach the phone with their patches whole", async () => {
    const patch = "+строка\n".repeat(2_000)
    const api = mobileApi(async (method, route) => {
      if (route === "/api/vcs/diff") return { data: [{ file: "a.ts", patch }] }
      if (route === "/api/session/s") return { data: { location: { directory: "/p" } } }
      return { data: {} }
    })
    const got = (await api.run(record, "changes.list", { session: "s" })) as unknown as { files: { patch: string }[] }
    expect(got.files[0]!.patch).toBe(patch)
  })

  test("session.message hands the message whole", async () => {
    const long = "вывод ".repeat(2_000)
    const whole = {
      type: "assistant",
      id: "m1",
      content: [
        {
          type: "tool",
          id: "t1",
          name: "execute",
          state: { status: "completed", input: { code: long }, content: [{ type: "text", text: long }] },
        },
      ],
    }
    const seen: string[] = []
    const api = mobileApi(async (method, route) => {
      seen.push(`${method} ${route}`)
      return route === "/api/session/s/message/m1" ? { data: whole } : { data: [] }
    })
    expect(await api.run(record, "session.message", { session: "s", message: "m1" })).toMatchObject({ message: whole })
    expect(seen).toContain("GET /api/session/s/message/m1")
  })

  // #762: the phone sees the session's subagents and which of them work — background ones too,
  // and ones whose call is not loaded on the phone yet.
  test("session.state lists the session's subagents and which of them run", async () => {
    let query: Record<string, unknown> | undefined
    const api = mobileApi(async (method, route, options) => {
      if (route === "/api/session") {
        // The first list is the chat's own helpers; a running one's helpers are asked next (R24).
        query ??= options?.query as Record<string, unknown>
        if ((options?.query as { parentID?: string } | undefined)?.parentID !== "s") return { data: [] }
        return {
          data: [
            {
              id: "k2",
              parentID: "s",
              projectID: "p1",
              title: "Ревью фактов",
              agent: "review",
              time: { created: 2, updated: 3 },
            },
            { id: "k1", parentID: "s", projectID: "p1", title: "Ревью вёрстки", time: { created: 1, updated: 2 } },
          ],
        }
      }
      if (route === "/api/session/active") return { data: { k2: {} } }
      if (route === "/api/session/s") return { data: { id: "s", location: { directory: "/w" } } }
      if (route === "/api/rpc/buff.goal/get") return { output: {} }
      return { data: [] }
    })
    const got = (await api.run(record, "session.state", { session: "s" })) as Record<string, unknown>
    expect(query?.parentID).toBe("s")
    expect(got.subagents).toEqual([
      { id: "k2", title: "Ревью фактов", agent: "review", running: true },
      { id: "k1", title: "Ревью вёрстки", running: false },
    ])
  })

  test("a file from the phone arrives in chunks and goes into the prompt whole", async () => {
    calls.length = 0
    await api.run(record, "attachment_upload", {
      id: "u1",
      seq: 1,
      of: 2,
      name: "a.png",
      mime: "image/png",
      data: "CD==",
    })
    await api.run(record, "attachment_upload", {
      id: "u1",
      seq: 0,
      of: 2,
      name: "a.png",
      mime: "image/png",
      data: "AB",
    })
    await api.run(record, "session.prompt", { session: "s1", text: "смотри", attachments: [{ upload_id: "u1" }] })
    expect(calls.at(-1)?.body).toEqual({
      text: "смотри",
      metadata: { source: "phone" },
      files: [{ uri: "data:image/png;base64,ABCD==", name: "a.png" }],
      delivery: "steer",
    })
    // #676: the body is what the prompt endpoint takes — the schema decides, not this fake.
    expect(() =>
      Schema.decodeUnknownSync(Schema.Array(PromptInput.FileAttachment))(
        (calls.at(-1)?.body as { files: unknown }).files,
      ),
    ).not.toThrow()
    await expect(
      api.run(record, "session.prompt", { session: "s1", attachments: [{ upload_id: "u1" }] }),
    ).rejects.toBeInstanceOf(RefusalError)
  })

  // #1146: the phone puts «[Картинка 1]» in the text where the picture goes and names that mark on the file;
  // the file carries its place in the text as sent (the text is trimmed first), so the model and the
  // chat's history know which picture is which.
  test("a file's mark from the phone becomes its mention at the mark's place in the sent text", async () => {
    calls.length = 0
    for (const id of ["m1", "m2"])
      await api.run(record, "attachment_upload", { id, seq: 0, of: 1, name: `${id}.png`, mime: "image/png", data: "AB==" })
    await api.run(record, "session.prompt", {
      session: "s1",
      text: "  на [Картинка 1] и на [Картинка 2] ",
      attachments: [
        { upload_id: "m1", mark: "[Картинка 1]" },
        { upload_id: "m2", mark: "[Картинка 2]" },
      ],
    })
    const files = (calls.at(-1)?.body as { files: { mention?: unknown }[] }).files
    expect(files.map((f) => f.mention)).toEqual([
      { start: 3, end: 15, text: "[Картинка 1]" },
      { start: 21, end: 33, text: "[Картинка 2]" },
    ])
    expect(() => Schema.decodeUnknownSync(Schema.Array(PromptInput.FileAttachment))(files)).not.toThrow()
  })

  test("a mark the text no longer has is not invented: the file goes without a mention", async () => {
    calls.length = 0
    await api.run(record, "attachment_upload", { id: "m3", seq: 0, of: 1, name: "c.png", mime: "image/png", data: "AB==" })
    await api.run(record, "session.prompt", {
      session: "s1",
      text: "просто текст",
      attachments: [{ upload_id: "m3", mark: "[Картинка 1]" }],
    })
    expect((calls.at(-1)?.body as { files: { mention?: unknown }[] }).files[0]?.mention).toBeUndefined()
  })

  test("a folder's listing separates by a slash on Windows too; elsewhere a backslash is part of a name (#1202)", async () => {
    const list = (directory: string, entries: unknown[]) =>
      mobileApi(async (method, route) => {
        if (route.startsWith("/api/session/")) return { data: { location: { directory } } }
        return route === "/api/fs/list" ? { data: entries } : call(method, route)
      }).run(record, "files.list", { session: "s1", path: "tasks/" })
    const windows = [
      { path: "tasks\\Хон 16\\", type: "directory" },
      { path: "tasks\\plan.md", type: "file" },
    ]
    const slashed = {
      ok: true as const,
      entries: [
        { path: "tasks/Хон 16/", type: "directory" },
        { path: "tasks/plan.md", type: "file" },
      ],
    }
    expect(await list("C:\\NX for Claude", windows)).toEqual(slashed)
    expect(await list("\\\\nas\\share", windows)).toEqual(slashed)
    const linux = [{ path: "tasks/a\\b.txt", type: "file" }]
    expect(await list("/work/shop", linux)).toEqual({ ok: true, entries: linux })
  })

  test("files only inside the session's project, read in parts; RPC only from the list", async () => {
    const folder = await projectWith({ "a.txt": new Uint8Array(200 * 1024).fill(65) })
    const filesApi = mobileApi(
      async (method, route) =>
        route.startsWith("/api/session/") ? { data: { location: { directory: folder } } } : call(method, route),
    )
    await expect(filesApi.run(record, "files.read", { session: "s1", path: "../etc/passwd" })).rejects.toBeInstanceOf(
      RefusalError,
    )
    const first = (await filesApi.run(record, "files.read", { session: "s1", path: "a.txt" })) as Record<
      string,
      unknown
    >
    expect(first.size).toBe(200 * 1024)
    expect(first.next).toBe(93 * 1024)
    expect((first.text as string).length).toBe(93 * 1024)
    await expect(
      filesApi.run(record, "rpc", { session: "s1", id: "buff.memory", method: "list" }),
    ).rejects.toBeInstanceOf(RefusalError)
    await expect(
      filesApi.run(record, "rpc", { session: "s1", id: "buff.git", method: "reset" }),
    ).rejects.toBeInstanceOf(RefusalError)
  })

  // #708: документ (docx — zip, его тип содержит «xml») — байтами, не текстом; raw — всегда байтами,
  // чтобы телефон собрал большой файл из частей целиком.
  test("a document travels as bytes, and raw always does", async () => {
    const zipLike = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x41, 0x42])
    const text = new TextEncoder().encode("привет")
    const folder = await projectWith({ "a.docx": zipLike, "a.md": text })
    const files = mobileApi(async (_m, route) =>
      route.startsWith("/api/session/") ? { data: { location: { directory: folder } } } : { data: {} },
    )
    const doc = (await files.run(record, "files.read", { session: "s1", path: "a.docx" })) as Record<
      string,
      unknown
    >
    expect(doc.base64).toBe(Buffer.from(zipLike).toString("base64"))
    expect(doc.text).toBeUndefined()
    expect(
      ((await files.run(record, "files.read", { session: "s1", path: "a.md" })) as Record<string, unknown>).text,
    ).toBe("привет")
    const raw = (await files.run(record, "files.read", { session: "s1", path: "a.md", raw: true })) as Record<
      string,
      unknown
    >
    expect(raw.base64).toBe(Buffer.from(text).toString("base64"))
    expect(BuffMobileText.isText("application/json", new Uint8Array([0]))).toBe(true)
    expect(BuffMobileText.isText("application/pdf", new TextEncoder().encode("%PDF-1.7"))).toBe(false)
    expect(BuffMobileText.isText("application/octet-stream", new TextEncoder().encode("plain"))).toBe(true)
  })

  // #765: Self-setup mode from the phone — the RPC, the session's agent and setup mark, global forms and their owner.
  test("setup mode: buff.setup is allowed, a setup session is marked, a global form keeps its owner and is answered to it", async () => {
    const seen: Array<{ method: string; path: string; body?: unknown }> = []
    const setupApi = mobileApi(async (method, route, options) => {
      seen.push({ method, path: route, body: options?.body })
      if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
      if (route === "/api/session")
        return {
          data: [{ id: "s", projectID: "p1", title: "Почта", agent: "setup", time: { created: 1, updated: 3 } }],
        }
      if (route === "/api/session/s")
        return { data: { id: "s", agent: "setup", title: "Почта", location: { directory: "/work/shop" } } }
      if (route === "/api/session/s/form") return { data: [{ id: "f1", sessionID: "s", title: "Ключ", fields: [] }] }
      if (route === "/api/form")
        return {
          data: [
            { id: "g1", sessionID: "global", title: "knowledge", fields: [] },
            { id: "f9", sessionID: "other", title: "чужая", fields: [] },
          ],
        }
      if (route === "/api/rpc/buff.setup/open") return { output: { session: "s2" } }
      return { data: {} }
    })
    const listed = (await setupApi.run(record, "sessions.list", { project: "p1" })) as unknown as {
      sessions: { agent?: string }[]
    }
    expect(listed.sessions[0]?.agent).toBe("setup")
    const state = (await setupApi.run(record, "session.state", { session: "s" })) as unknown as {
      setup?: boolean
      forms: { id: string }[]
    }
    expect(state.setup).toBe(true)
    expect(state.forms.map((f) => f.id)).toEqual(["f1", "g1"])
    await setupApi.run(record, "question.answer", { session: "s", form: "g1", owner: "global", answer: { add: true } })
    await setupApi.run(record, "question.cancel", { session: "s", form: "f1" })
    expect(seen.filter((c) => c.path.includes("/form/")).map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /api/session/global/form/g1/reply",
      "DELETE /api/session/s/form/f1",
    ])
    const opened = (await setupApi.run(record, "rpc", {
      project: "p1",
      id: "buff.setup",
      method: "open",
      input: {},
    })) as {
      output?: unknown
    }
    expect(opened.output).toEqual({ session: "s2" })
    await expect(
      setupApi.run(record, "rpc", { project: "p1", id: "buff.setup", method: "nope" }),
    ).rejects.toBeInstanceOf(RefusalError)
  })

  test("what the phone may not do is refused", async () => {
    await expect(api.run(record, "files.write", {})).rejects.toBeInstanceOf(RefusalError)
    await expect(
      api.run(record, "permission.answer", { session: "s", request: "r", decision: "maybe" }),
    ).rejects.toBeInstanceOf(RefusalError)
  })
})

/** A gateway in memory: registration, offers, revocations. */
function fakeGateway(answer?: (subject: string, body: Record<string, unknown>) => object | undefined) {
  const sent: Array<{ subject: string; body: Record<string, unknown> }> = []
  const conn: RelayConn = {
    subscribe: (subject, o) => {
      subs.set(subject, o.callback)
      return { unsubscribe: () => void subs.delete(subject) }
    },
    publish: (subject, data) => {
      const body = JSON.parse(new TextDecoder().decode(data)) as Record<string, unknown>
      sent.push({ subject, body })
      const said = subject.startsWith("relay.cmd.register.")
        ? { ok: true, token: "peer-token", exp: 4_600, pairs: [] }
        : (answer?.(subject, body) ?? { ok: true, pairId: "P2" })
      const reply = subs.get(String(body.reply))
      reply?.(null, { subject: String(body.reply), data: new TextEncoder().encode(JSON.stringify(said)) })
    },
    close: async () => {},
    closed: () => new Promise(() => {}),
  }
  const subs = new Map<string, Parameters<RelayConn["subscribe"]>[1]["callback"]>()
  /** The gateway says something on a subject (its control messages to the machine). */
  const say = (subject: string, body: object) =>
    subs.get(subject)?.(null, { subject, data: new TextEncoder().encode(JSON.stringify(body)) })
  return { conn, sent, say }
}

describe("agent", () => {
  test("a machine registers without a licence, offers pairing and revokes at the gateway", async () => {
    const gw = fakeGateway()
    const store = fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m"))
    const agent = new MobileAgent({
      store,
      connect: async () => gw.conn,
      gatewayHost: "dev.buff.systems",
      display: () => "laptop",
      exec: async () => ({ ok: true }),
      now: () => 1_000,
    })
    await agent.start()
    expect(gw.sent.length).toBe(0) // no phones yet: the machine stays off the gateway

    const view = await agent.offer("code")
    const register = gw.sent.find((s) => s.subject.startsWith("relay.cmd.register."))!
    expect(register.body.kind).toBe("machine")
    expect("license" in register.body).toBe(false)
    expect(view.state).toBe("offered")
    expect(view.link).toContain("dev.buff.systems")
    expect(agent.offers().map((o) => o.offerId)).toEqual([view.offerId])

    await store.saveDevice({ ...record, peer: (await store.identity()).id })
    await agent.revoke("phone")
    expect(gw.sent.at(-1)?.subject).toMatch(/^relay\.cmd\.revoke\./)
    expect(gw.sent.at(-1)?.body.pairId).toBe("P1")
    expect(await agent.phones()).toEqual([])
    await agent.stop()
  })

  // #918: the gateway tells the machine each pair's use; the phones list carries it.
  test("each paired phone carries its pair's traffic today as the gateway told it", async () => {
    const gw = fakeGateway()
    const store = fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m"))
    const agent = new MobileAgent({
      store,
      connect: async () => gw.conn,
      gatewayHost: "dev.buff.systems",
      display: () => "laptop",
      exec: async () => ({ ok: true }),
      now: () => 1_000,
    })
    const me = (await store.identity()).id
    await store.saveDevice({ ...record, peer: me })
    await agent.start()
    expect((await agent.phones())[0]?.usage).toBeUndefined()
    gw.say(`relay.ctrl.${me}`, { type: "usage", with: "phone", bytes: 300, limit: 1000, day: "2026-11-12" })
    expect((await agent.phones())[0]?.usage).toEqual({ bytes: 300, limit: 1000, day: "2026-11-12", exhausted: false })
    await agent.stop()
  })

  test("signed into an install, the machine names it as home; a home that forbids phones refuses offers and ends the pairs", async () => {
    const gw = fakeGateway()
    const store = fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m"))
    const agent = new MobileAgent({
      store,
      connect: async () => gw.conn,
      gatewayHost: "dev.buff.systems",
      display: () => "laptop",
      exec: async () => ({ ok: true }),
      now: () => 1_000,
    })
    const home = "H".repeat(43)
    await agent.setHome({ peer: home, name: "acme", kind: "install", forbidden: false })
    await agent.offer("code")
    expect(gw.sent.find((s) => s.subject.startsWith("relay.cmd.register."))!.body.home).toBe(home)
    expect(agent.status(0).home).toEqual({ name: "acme", kind: "install", forbidden: false })

    await store.saveDevice({ ...record, peer: (await store.identity()).id })
    await agent.setHome({ peer: home, name: "acme", kind: "install", forbidden: true })
    expect(await agent.phones()).toEqual([])
    expect(gw.sent.some((s) => s.subject.startsWith("relay.cmd.revoke.") && s.body.pairId === "P1")).toBe(true)
    await expect(agent.offer("qr")).rejects.toThrow(/«acme»/)
    expect(agent.offers()).toEqual([])

    await agent.setHome(null)
    expect(agent.status(0).home).toBeNull()
    await agent.stop()
  })

  test("the phone learns where the machine is signed in: asked on connect, told when it changes (#684)", async () => {
    const gw = fakeGateway()
    const store = fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m"))
    const agent = new MobileAgent({
      store,
      connect: async () => gw.conn,
      gatewayHost: "dev.buff.systems",
      display: () => "laptop",
      exec: async () => ({ ok: true }),
      now: () => 1_000,
    })
    await store.saveDevice({ ...record, peer: (await store.identity()).id })
    const told: Array<[string, unknown]> = []
    agent.push = (device, payload) => void told.push([device, payload])
    // Not checked yet since the start: nothing said — the phone keeps what it knew.
    expect(agent.homeAnswer()).toEqual({})
    const home = { peer: "H".repeat(43), name: "acme", kind: "install" as const, forbidden: false }
    await agent.setHome(home)
    expect(agent.homeAnswer()).toEqual({ home: { name: "acme", kind: "install" } })
    expect(told).toEqual([
      ["phone", { kind: "event", stream: "machine.home", record: { home: { name: "acme", kind: "install" } } }],
    ])
    await agent.setHome(home)
    expect(told.length).toBe(1) // the same home again: nothing new to tell
    await agent.setHome(null)
    expect(agent.homeAnswer()).toEqual({ home: null })
    expect(told.at(-1)).toEqual(["phone", { kind: "event", stream: "machine.home", record: { home: null } }])
    await agent.stop()
  })

  test("a record broadcast goes to every paired phone, not to a revoked one (#1138)", async () => {
    const gw = fakeGateway()
    const store = fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m"))
    const agent = new MobileAgent({
      store,
      connect: async () => gw.conn,
      gatewayHost: "dev.buff.systems",
      display: () => "laptop",
      exec: async () => ({ ok: true }),
      now: () => 1_000,
    })
    const peer = (await store.identity()).id
    await store.saveDevice({ ...record, peer, device: "pixel", pairId: "P1" })
    await store.saveDevice({ ...record, peer, device: "old", pairId: "P2", revoked: 2_000 })
    const told: Array<[string, unknown]> = []
    agent.push = (device, payload) => void told.push([device, payload])
    const answered = { type: "answered", scope: "machine", answer: "declined" }
    await agent.broadcast("bc.harness", answered)
    expect(told).toEqual([["pixel", { kind: "event", stream: "bc.harness", record: answered }]])
  })

  test("a notice goes sealed to each paired phone except the one already watching", async () => {
    const gw = fakeGateway()
    const store = fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m"))
    const agent = new MobileAgent({
      store,
      connect: async () => gw.conn,
      gatewayHost: "dev.buff.systems",
      display: () => "laptop",
      exec: async () => ({ ok: true }),
      now: () => 1_000,
    })
    const machine = await store.identity()
    const [pixel, iphone] = [generateIdentity().identity, generateIdentity().identity]
    for (const [phone, pairId] of [
      [pixel, "P1"],
      [iphone, "P2"],
    ] as const)
      await store.saveDevice({ ...record, peer: machine.id, device: phone.id, dh: b64u(phone.dhPublic), pairId })
    await agent.start()
    const message = { title: "Агент ждёт разрешения", body: "Поиск · laptop", link: "buff://m/session/s", at: 1 }
    expect(await agent.notify(message, (device) => device === iphone.id)).toBe(1)
    const sent = gw.sent.filter((s) => s.subject.startsWith("relay.cmd.push_send."))
    expect(sent.map((s) => s.body.to)).toEqual([pixel.id])
    const push = sent[0]!.body.push as SealedPush
    expect(openPush(pixel, { id: machine.id, dhPublic: machine.dhPublic }, push)).toEqual(message)
    await agent.stop()
  })

  test("a device with no push address is not asked again until it comes in (#1151)", async () => {
    // A browser signed in to a cloud machine never has one: a notice per finished reply to each of
    // them was a stream of refusals at the gateway.
    const gw = fakeGateway((subject, body) =>
      subject.startsWith("relay.cmd.push_send.") && body.to === browser.id
        ? { ok: false, error: "relay: the device has no push address" }
        : undefined,
    )
    const store = fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m"))
    const agent = new MobileAgent({
      store,
      connect: async () => gw.conn,
      gatewayHost: "dev.buff.systems",
      display: () => "laptop",
      exec: async () => ({ ok: true }),
      now: () => 1_000,
    })
    const machine = await store.identity()
    const [pixel, browser] = [generateIdentity().identity, generateIdentity().identity]
    for (const [device, pairId] of [
      [pixel, "P1"],
      [browser, "P2"],
    ] as const)
      await store.saveDevice({ ...record, peer: machine.id, device: device.id, dh: b64u(device.dhPublic), pairId })
    await agent.start()
    const message = { title: "Готово", body: "Поиск · laptop", link: "buff://m/session/s", at: 1 }
    const asked = () => gw.sent.filter((s) => s.subject.startsWith("relay.cmd.push_send.")).map((s) => s.body.to)
    expect(await agent.notify(message)).toBe(1)
    expect(await agent.notify(message)).toBe(1)
    expect(asked()).toEqual([pixel.id, browser.id, pixel.id])
    // The browser is heard again (a frame of its own): it may have an address now.
    const heard = spyOn(RelayHost.prototype, "seen").mockImplementation((_peer, device) => (device === browser.id ? 5_000 : null))
    await agent.notify(message)
    heard.mockRestore()
    expect(asked().slice(3)).toEqual([pixel.id, browser.id])
    await agent.stop()
  })

  test("without the gateway an offer says so in words", async () => {
    const agent = new MobileAgent({
      store: fileStore(path.join(await mkdtemp(path.join(os.tmpdir(), "mobile-")), "m")),
      connect: async () => {
        throw new Error("ECONNREFUSED")
      },
      gatewayHost: "buff.systems",
      display: () => "laptop",
      exec: async () => ({ ok: true }),
      now: () => 1_000,
    })
    await expect(agent.offer("qr")).rejects.toThrow(/Нет связи со шлюзом buff.systems|No link to the gateway buff.systems/)
    await agent.stop()
  })
})

// Модели для телефона — как в композере окна (#743, #1143): каждая модель включена, пока человек не
// выключил её в окне; модель последнего чата остаётся в списке.
describe("models as the window shows them (#743, #1143)", () => {
  const list = [
    { id: "sonnet-5", modelID: "sonnet-5", providerID: "anthropic", name: "Sonnet 5" },
    { id: "sonnet-4", modelID: "sonnet-4", providerID: "anthropic", name: "Sonnet 4" },
    { id: "opus-5", modelID: "opus-5", providerID: "anthropic", name: "Opus 5" },
    { id: "glm", modelID: "glm", providerID: "litellm", name: "GLM" },
  ]
  const ids = list.map((m) => `${m.providerID}/${m.id}`)
  const api = (
    prefs: { providerID: string; modelID: string; visibility: "show" | "hide" }[],
    sessions: unknown[] = [],
    models: unknown[] = list,
  ) =>
    mobileApi(
      async (method, route) => {
        if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
        if (route === "/api/model") return { data: models }
        if (route === "/api/model/default") return { data: list[1] }
        if (route === "/api/session") return { data: sessions }
        return { data: null }
      },
      undefined,
      { modelPrefs: async () => prefs, namedMs: 0 },
    )
  const off = (modelID: string, providerID = "anthropic") => ({ providerID, modelID, visibility: "hide" as const })

  type Listed = { models: { id: string; name?: string }[]; default?: string }
  test("without choices the phone sees every model; the default is the service's", async () => {
    const got = (await api([]).run(record, "models.list", { project: "p1" })) as unknown as Listed
    expect(got.models.map((m) => m.id)).toEqual(ids)
    expect(got.default).toBe("anthropic/sonnet-4")
  })

  test("a model the person switched off is gone; the default moves to one still on", async () => {
    const got = (await api([off("sonnet-4"), off("sonnet-5")]).run(record, "models.list", { project: "p1" })) as unknown as Listed
    expect(got.models.map((m) => m.id)).toEqual(["anthropic/opus-5", "litellm/glm"])
    expect(got.default).toBe("anthropic/opus-5")
    await expect(
      api([off("sonnet-4")]).run(record, "session.new", { project: "p1", model: "anthropic/sonnet-4" }),
    ).rejects.toBeInstanceOf(RefusalError)
  })

  test("the model of the last chat stays listed, switched off or not", async () => {
    const last = {
      id: "s1",
      projectID: "p1",
      time: { created: 1, updated: 2 },
      model: { id: "opus-5", providerID: "anthropic" },
    }
    const all = list.map((m) => off(m.id, m.providerID))
    const got = (await api(all, [last]).run(record, "models.list", { project: "p1" })) as unknown as Listed
    expect(got.models.map((m) => m.id)).toEqual(["anthropic/opus-5"])
    expect(got.default).toBe("anthropic/opus-5")
  })

  // #757: after a refusal with files the phone looks for a model that reads them among all of them.
  test("all: true lists every model, switched-off ones too", async () => {
    const got = (await api([off("sonnet-5")]).run(record, "models.list", { project: "p1", all: true })) as unknown as Listed
    expect(got.models).toHaveLength(list.length)
  })

  test("choices name the catalogue id: the «fast» variant shares its API id yet is told apart", async () => {
    const twin = [...list, { id: "sonnet-5-fast", modelID: "sonnet-5", providerID: "anthropic", name: "Sonnet 5 Fast" }]
    const chosen = (await api([off("sonnet-5")], [], twin).run(record, "models.list", {
      project: "p1",
    })) as unknown as Listed
    expect(chosen.models.map((m) => `${m.id}:${m.name}`)).toEqual([
      "anthropic/sonnet-4:Sonnet 4",
      "anthropic/opus-5:Opus 5",
      "litellm/glm:GLM",
      "anthropic/sonnet-5:Sonnet 5 Fast",
    ])
  })
})

// #757: ход упал на файлах — телефон предлагает разобрать их кодом, сменить модель или продолжить без них.
describe("a turn that failed on files (#757)", () => {
  const sent: { method: string; path: string; body?: unknown }[] = []
  const api = mobileApi(async (method, route, init) => {
    sent.push({ method, path: route, body: (init as { body?: unknown } | undefined)?.body })
    if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
    if (route === "/api/session") return { data: [] }
    if (route === "/api/model")
      return {
        data: [
          {
            id: "m",
            modelID: "glm",
            providerID: "litellm",
            name: "GLM",
            capabilities: { tools: true, input: ["text"], output: ["text"] },
          },
          {
            id: "n",
            modelID: "kimi",
            providerID: "litellm",
            name: "Kimi",
            capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] },
          },
        ],
      }
    // Only by its id (#1205): in a long turn the request is far behind the newest page.
    if (route === "/api/session/s1/message") throw new Error("the page does not reach the request")
    if (route === "/api/session/s1/message/a2")
      return { data: { id: "a2", type: "assistant", error: { type: "provider.invalid-request", message: "no images" } } }
    if (route === "/api/session/s1/message/u2")
      return {
        data: {
          id: "u2",
          type: "user",
          text: "что на картинке?",
          files: [{ data: "aGVsbG8=", mime: "image/png", name: "logo.png", source: { type: "inline" } }],
          metadata: { source: "phone", model: { id: "glm", providerID: "litellm" } },
        },
      }
    return { data: {} }
  })

  test("each model says which kinds of files it reads", async () => {
    expect((await api.run(record, "models.list", { project: "p1" })).models).toEqual([
      { id: "litellm/glm", name: "GLM", provider: "litellm", input: ["text"] },
      { id: "litellm/kimi", name: "Kimi", provider: "litellm", input: ["text", "image", "pdf"] },
    ])
  })

  test("a message can stop sending a format of files to the model", async () => {
    sent.length = 0
    await api.run(record, "session.prompt", {
      session: "s1",
      text: "без файлов",
      omitMedia: ["image", "nonsense", 7],
      omitAs: "ignore",
    })
    expect(sent.at(-1)).toEqual({
      method: "POST",
      path: "/api/session/s1/prompt",
      body: {
        text: "без файлов",
        metadata: { source: "phone", omitMedia: ["image"], omitAs: "ignore" },
        delivery: "steer",
      },
    })
  })

  test("the failed message goes again as it was, on the model chosen now", async () => {
    sent.length = 0
    await api.run(record, "session.retry", { session: "s1", message: "u2" })
    expect(sent.at(-1)).toEqual({
      method: "POST",
      path: "/api/session/s1/prompt",
      body: {
        text: "что на картинке?",
        files: [{ uri: "data:image/png;base64,aGVsbG8=", name: "logo.png" }],
        metadata: { source: "phone" },
      },
    })
    for (const message of ["gone", "a2"])
      await expect(api.run(record, "session.retry", { session: "s1", message })).rejects.toBeInstanceOf(RefusalError)
  })
})

// #811: the phone sends while the agent works — the message waits for the end of the turn (queue),
// «send now» steers it; the phone sees what waits and can drop it.
describe("message queue from the phone (#811)", () => {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const api = mobileApi(async (method, route, options) => {
    calls.push({ method, path: route, body: options?.body })
    if (route === "/api/session/active") return { data: { s1: {} } }
    if (route === "/api/session/s1/inbox")
      return {
        data: [
          { id: "q1", type: "user", delivery: "queue", payload: { text: "и ещё тесты", files: [{ uri: "x" }] } },
          { id: "q2", type: "user", delivery: "steer", payload: { text: "уже уходит" } },
          { id: "q3", type: "synthetic", delivery: "queue", payload: { text: "служебное" } },
        ],
      }
    return { data: [] }
  })

  test("a prompt waits for the end of the turn unless the phone asks to send it now", async () => {
    await api.run(record, "session.prompt", { session: "s1", text: "потом" })
    expect((calls.at(-1)?.body as { delivery: string }).delivery).toBe("queue")
    await api.run(record, "session.prompt", { session: "s1", text: "сейчас", delivery: "steer" })
    expect((calls.at(-1)?.body as { delivery: string }).delivery).toBe("steer")
    await expect(
      api.run(record, "session.prompt", { session: "s1", text: "x", delivery: "later" }),
    ).rejects.toBeInstanceOf(RefusalError)
  })

  // #969: with nothing running, a prompt without a delivery goes now, as the window sends it. Queued,
  // it waited behind input already waiting as a steer — the reminder of a «План» switch — which
  // ran a turn of its own first while the person's message stood in the queue.
  test("an idle session takes a prompt now when the phone names no delivery", async () => {
    await api.run(record, "session.prompt", { session: "s2", text: "сразу" })
    expect((calls.at(-1)?.body as { delivery: string }).delivery).toBe("steer")
    await api.run(record, "session.prompt", { session: "s2", text: "в очередь", delivery: "queue" })
    expect((calls.at(-1)?.body as { delivery: string }).delivery).toBe("queue")
  })

  test("the session state lists the user's queued messages only", async () => {
    const got = (await api.run(record, "session.watch", { session: "s1" })) as Record<string, unknown>
    expect(got.queued).toEqual([{ id: "q1", text: "и ещё тесты", files: 1 }])
  })

  test("a queued message can be dropped or sent at once", async () => {
    await api.run(record, "session.queue.cancel", { session: "s1", id: "q1" })
    expect(calls.at(-1)).toEqual({ method: "DELETE", path: "/api/session/s1/inbox/q1", body: undefined })
    await api.run(record, "session.queue.send", { session: "s1", id: "q1" })
    expect(calls.at(-1)).toEqual({ method: "PATCH", path: "/api/session/s1/inbox/q1", body: { delivery: "steer" } })
  })
})

// #929: a failed turn reaches the phone already explained, in both languages — the phone picks its own.
describe("failures in the phone's words (#929)", () => {
  const REFUSED = "ConnectionRefused: Unable to connect. Is the computer able to access the url?"
  const BUDGET = "Лимит подписки исчерпан. Сколько использовано и когда лимит обновится — в разделе «Расход»."
  const failed = (id: string, error: Record<string, unknown>, providerID = "litellm") => ({
    type: "assistant",
    id,
    model: { id: "glm", providerID },
    content: [],
    error,
  })
  const seen: string[] = []
  const api = mobileApi(async (method, route) => {
    seen.push(`${method} ${route}`)
    if (route === "/api/session/s") return { data: { id: "s", location: { directory: "/work/shop" } } }
    if (route === "/api/provider") return { data: [{ id: "litellm", name: "LiteLLM" }] }
    if (route === "/api/session/s/message")
      return {
        data: [
          failed("a1", { type: "provider.transport", message: REFUSED }),
          failed("a2", { type: "provider.auth", message: "x".repeat(5_000), status: 401 }, "openrouter"),
          failed("a3", { type: "aborted", message: "interrupted" }),
          { type: "user", id: "u1", text: "привет" },
          failed("a4", { type: "provider.quota", message: BUDGET, status: 422 }, "gw"),
          failed("a5", {
            type: "provider.invalid-request",
            message: "Request body too large (limit 7864320 bytes)",
            status: 400,
            attachments: [{ name: "source.png", mime: "image/png" }],
          }),
          failed("a6", { type: "provider.invalid-request", message: "bad image", status: 400, attachments: [{ name: "a.png", mime: "image/png" }] }),
        ],
      }
    if (route === "/api/session/s/message/a1") return { data: failed("a1", { type: "provider.transport", message: REFUSED }) }
    return { data: [] }
  })
  const page = async () =>
    ((await api.run(record, "session.messages", { session: "s" })) as unknown as { data: Record<string, unknown>[] })
      .data

  test("a failed message carries the reason in both languages, the raw words only in the details", async () => {
    const [refused] = await page()
    expect(refused!.failure).toEqual({
      ru: {
        text: "LiteLLM недоступен: не удаётся подключиться к его адресу. Проверьте, что сервер провайдера запущен и адрес указан верно, затем повторите.",
        details: `Тип: provider.transport\nСообщение: ${REFUSED}`,
      },
      en: {
        text: "LiteLLM is unreachable: cannot connect to its address. Check that the provider's server is running and the address is right, then retry.",
        details: `Type: provider.transport\nMessage: ${REFUSED}`,
      },
    })
  })

  test("the action comes along; an unknown provider is named by its id; the reason is not clipped", async () => {
    const [, key] = await page()
    const failure = key!.failure as { ru: { text: string; action?: string; details: string }; en: { text: string } }
    expect(failure.ru.action).toBe("replace-key")
    expect(failure.en.text).toStartWith("openrouter rejected the key (response 401: ")
    expect(failure.ru.details).toEndWith("x".repeat(5_000))
  })

  // #1014: the cloud machine's broker (`gw`) says a used-up subscription limit for a person; the
  // client closes sending on the error's type and shows these words in either language.
  test("a used-up subscription limit reaches the client as provider.quota with the broker's plain words", async () => {
    const budget = (await page())[4]!
    expect(budget.error).toMatchObject({ type: "provider.quota", status: 422, message: BUDGET })
    expect(budget.failure).toEqual({
      ru: { text: BUDGET, details: `Тип: provider.quota\nКод ответа: 422\nСообщение: ${BUDGET}` },
      en: { text: BUDGET, details: `Type: provider.quota\nResponse code: 422\nMessage: ${BUDGET}` },
    })
  })

  test("an interrupted turn and other messages carry no failure", async () => {
    const [, , aborted, user] = await page()
    expect(aborted!.failure).toBeUndefined()
    expect(user!.failure).toBeUndefined()
  })

  // #1034: the phone builds its files card from the error's attachments — a size refusal has none.
  test("a refusal for the request's size reaches the phone without the files, in words that say what to do", async () => {
    const [, , , , , size, format] = await page()
    expect((size!.error as Record<string, unknown>).attachments).toBeUndefined()
    expect((size!.failure as { ru: { text: string } }).ru.text).toBe(
      "Запрос слишком большой для провайдера модели (ответ 400: Request body too large (limit 7864320 bytes)): с каждым запросом отправляется весь чат вместе с картинками и файлами. Начните новый чат или сожмите этот: «Сжать чат» (/compact).",
    )
    expect((format!.error as Record<string, unknown>).attachments).toEqual([{ name: "a.png", mime: "image/png" }])
  })

  test("the session state and the whole message carry it too; provider names are read once per folder", async () => {
    seen.length = 0
    const state = await api.state("s")
    expect((state.messages[0] as Record<string, unknown>).failure).toMatchObject({ en: { text: expect.stringContaining("LiteLLM") } })
    const whole = (await api.run(record, "session.message", { session: "s", message: "a1" })) as unknown as {
      message: Record<string, unknown>
    }
    expect(whole.message.failure).toMatchObject({ ru: { text: expect.stringContaining("LiteLLM недоступен") } })
    expect(seen.filter((x) => x === "GET /api/provider")).toHaveLength(0)
  })
})

// #929: a goal paused by a failed turn, and the next iteration's note, are explained for the phone too.
describe("a goal's failed turn in the phone's words (#929)", () => {
  const cause = { error: { type: "provider.auth", message: "Invalid API key", status: 401 }, providerID: "openrouter" }
  const api = mobileApi(async (method, route) => {
    if (route === "/api/session/g") return { data: { id: "g", location: { directory: "/work/shop" } } }
    if (route === "/api/provider") return { data: [{ id: "openrouter", name: "OpenRouter" }] }
    if (route === "/api/rpc/buff.goal/get")
      return { output: { goal: { text: "Цель", status: "paused", iteration: 1, reason: "…", cause, started: 0, updated: 0 } } }
    if (route === "/api/session/g/message")
      return {
        data: [
          {
            type: "synthetic",
            id: "n1",
            text: "The goal is not reached yet…",
            metadata: { source: "buff-goal", summary: "Iteration 2: …", iteration: 2, cause },
          },
          { type: "synthetic", id: "n0", text: "…", metadata: { source: "buff-goal", summary: "Цель" } },
          { type: "synthetic", id: "n9", text: "…", metadata: { source: "buff-goal", iteration: 2, cause: { bad: 1 } } },
        ],
      }
    return { data: [] }
  })
  const key = {
    ru: "OpenRouter отклонил ключ (ответ 401: Invalid API key). Дело в ключе провайдера, а не в Buff Code и не во входе в Buff Systems. Проверьте, что ключ для запросов к моделям (у OpenRouter — API Key, не Management Key), и замените его.",
    en: "OpenRouter rejected the key (response 401: Invalid API key). The problem is the provider key, not Buff Code and not the Buff Systems sign-in. Check that the key is for model requests (for OpenRouter — an API Key, not a Management Key) and replace it.",
  }

  test("the goal carries the reason in both languages", async () => {
    const state = await api.state("g")
    expect((state.goal as Record<string, unknown>).failure).toEqual({
      ru: { text: key.ru, action: "replace-key", details: "Тип: provider.auth\nКод ответа: 401\nСообщение: Invalid API key" },
      en: { text: key.en, action: "replace-key", details: "Type: provider.auth\nResponse code: 401\nMessage: Invalid API key" },
    })
  })

  test("the iteration note reads whole in the phone's language; other notes and a broken cause carry nothing", async () => {
    const [note, plain, broken] = (await api.state("g")).messages as Record<string, unknown>[]
    expect(note!.failure).toMatchObject({
      ru: { text: `Итерация 2: ${key.ru}`, details: expect.stringContaining("Invalid API key") },
      en: { text: `Iteration 2: ${key.en}` },
    })
    expect(plain!.failure).toBeUndefined()
    expect(broken!.failure).toBeUndefined()
  })
})

// #929: a refusal of a phone's command is in the phone's language, whatever the machine speaks.
describe("refusals in the phone's language (#929)", () => {
  const api = mobileApi(async (_method, route) => {
    if (route === "/api/project") return [{ id: "p1", canonical: "/work/shop", time: { updated: 2 } }]
    return { data: [] }
  })
  const refusal = (op: string, args: Record<string, unknown>) =>
    api.run(record, op, args).then(
      () => undefined,
      (err: unknown) => err as Error,
    )

  test("a refusal follows args.lang", async () => {
    const ru = await refusal("session.state", { lang: "ru" })
    const en = await refusal("session.state", { lang: "en" })
    expect(ru).toBeInstanceOf(RefusalError)
    expect(ru!.message).toBe("Нужно поле session")
    expect(en!.message).toBe("The field session is required")
    expect((await refusal("models.list", { project: "nope", lang: "en" }))!.message).toBe("No such project on this machine")
  })

  test("what the phone cannot call is refused in its language too", async () => {
    expect((await refusal("rm.rf", { lang: "ru" }))!.message).toBe("Недоступно с телефона: rm.rf")
    expect((await refusal("rm.rf", { lang: "en" }))!.message).toBe("Not available from the phone: rm.rf")
    expect((await refusal("rpc", { id: "buff.secret", method: "read", lang: "ru" }))!.message).toBe(
      "Недоступно с телефона: buff.secret.read",
    )
  })

  test("a refusal of the links service is translated at the same boundary", async () => {
    const err = await phoneCommand({} as ShareLinks, "shares.nope", {}).catch((e: unknown) => e)
    expect((inLanguage(err, { lang: "ru" }) as Error).message).toBe("Недоступно с телефона: shares.nope")
    expect((inLanguage(err, { lang: "en" }) as Error).message).toBe("Not available from the phone: shares.nope")
    const other = new Error("boom")
    expect(inLanguage(other, { lang: "ru" })).toBe(other)
  })

  test("without a language the machine's one is used", async () => {
    const err = await refusal("rm.rf", {})
    expect(err).toBeInstanceOf(RefusalError)
    expect(["Недоступно с телефона: rm.rf", "Not available from the phone: rm.rf"]).toContain(err!.message)
  })
})

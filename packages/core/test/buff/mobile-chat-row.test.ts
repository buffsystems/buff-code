// #1144: строка чата, которую служба шлёт телефонам, — тот же вид, что в их списках.
import type { BuffBackground } from "@opencode/schema/buff-background"
import { describe, expect, test } from "bun:test"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

const HOME = "/home/user"
const SHOP = `${HOME}/projects/shop`
const machine = {
  home: HOME,
  cloud: false,
  limits: { uploadMaxBytes: 1000, memoryMaxChars: 500, mcpServersMax: 3, importMaxBytes: 1000 },
}

const session = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  title: id.toUpperCase(),
  projectID: "p1",
  location: { directory: SHOP },
  time: { created: 1, updated: 5 },
  ...more,
})

const SESSIONS: Record<string, ReturnType<typeof session>> = {
  s1: session("s1", { agent: "setup", metadata: { origin: "phone" } }),
  s2: session("s2", { parentID: "s1" }),
  s3: session("s3", { time: { created: 1, updated: 5, archived: 6 } }),
  s4: session("s4"),
  s5: session("s5", { parentID: "s2" }),
  h1: session("h1", { projectID: "home", location: { directory: HOME } }),
}

function server(
  input: {
    background?: string[]
    tasks?: BuffBackground.Task[]
    stopped?: string[]
    active?: string[]
    asked?: string[]
    unread?: { count: number; idle: number; viewed?: number }
    viewed?: unknown[]
    marks?: { archived?: string[]; sides?: string[]; pinned?: string[]; icons?: Record<string, unknown> }
    projects?: { id: string; canonical: string; name?: string; time: { updated: number } }[]
  } = {},
) {
  const call: Call = async (method, route, options) => {
    if (route === "/api/location") return { project: { id: "home" } }
    if (route === "/api/project")
      return [
        { id: "home", canonical: HOME, time: { updated: 2 } },
        { id: "p1", canonical: SHOP, name: "Shop", icon: { color: "blue" }, time: { updated: 3 } },
        ...(input.projects ?? []),
      ]
    if (route === "/api/session/active") return { data: Object.fromEntries((input.active ?? []).map((id) => [id, {}])) }
    if (route === "/api/permission/request") return { data: (input.asked ?? []).map((sessionID) => ({ sessionID })) }
    if (route === "/api/form") return { data: [] }
    if (route === "/api/rpc/buff.background/waiting")
      return { output: { sessions: input.background ?? [], ...(input.tasks ? { tasks: input.tasks } : {}) } }
    if (route === "/api/rpc/buff.background/stop") {
      input.stopped?.push((options?.body as { input: { id: string } }).input.id)
      return { output: { stopped: true } }
    }
    if (route === "/api/session/s1/message") return { data: [] }
    if (route === "/api/rpc/buff.session-marks/get") return { output: input.marks ?? {} }
    const seen = (x: ReturnType<typeof session>) =>
      input.unread && x.id === "s1"
        ? { ...x, unread: input.unread.count, time: { ...x.time, idle: input.unread.idle, viewed: input.unread.viewed } }
        : x
    if (route === "/api/session")
      return { data: Object.values(SESSIONS).filter((x) => x.projectID === "p1").map(seen) }
    if (route === "/api/session/s1/view") return void input.viewed?.push(options?.body)
    const id = route.match(/^\/api\/session\/(\w+)$/)?.[1]
    if (id && SESSIONS[id] && method === "GET") return { data: seen(SESSIONS[id]) }
    throw new Error(`server 404 ${route}`)
  }
  return mobileApi(call, undefined, { machine })
}

describe("chat row pushed to phones (#1144)", () => {
  test("a chat in a project: the row of the lists, with its agent and origin", async () => {
    expect(await server().chat("s1", false)).toEqual({
      type: "chat",
      chat: {
        id: "s1",
        title: "S1",
        project: "p1",
        projectID: "p1",
        created: 1,
        updated: 5,
        origin: "phone",
        running: false,
        pinned: false,
        agent: "setup",
      },
    })
  })

  test("a pinned chat with its own icon says both (#1241)", async () => {
    const icon = { type: "emoji", emoji: "🔥" }
    const got = await server({ marks: { pinned: ["s4", "s1"], icons: { s1: icon } } }).chat("s1", false)
    expect(got).toMatchObject({ type: "chat", chat: { id: "s1", pinned: true, pinOrder: 1, icon } })
  })

  test("a new chat carries its project, as projects.list gives it", async () => {
    const got = await server().chat("s4", true)
    expect(got.type === "chat" && got.project).toEqual({
      id: "p1",
      name: "Shop",
      directory: SHOP,
      updated: 3,
      sessions: 2,
      color: "blue",
    })
  })

  test("a changed project is told as projects.list gives it; one that is gone is not (#1235)", async () => {
    expect(await server().project("p1")).toEqual({
      type: "project",
      project: { id: "p1", name: "Shop", directory: SHOP, updated: 3, sessions: 2, color: "blue" },
    })
    expect(await server().project("p9")).toBeNull()
  })

  test("a project is named as the person named it, without a name — by its folder, on Windows too (#1235)", async () => {
    const at = (id: string, canonical: string, name?: string) => ({ id, canonical, ...(name === undefined ? {} : { name }), time: { updated: 1 } })
    const nx = "C:\\NX for Claude\\work\\mcp-nx\\nxopen-mcp"
    const rig = server({
      projects: [at("w1", nx), at("w2", nx, "NX tools"), at("w3", nx, ""), at("w4", "C:\\"), at("u1", "/home/user/a\\b")],
    })
    const { projects } = (await rig.run({} as never, "projects.list", {})) as unknown as { projects: { id: string; name: string; directory: string }[] }
    const names = Object.fromEntries(projects.map((p) => [p.id, p.name]))
    expect(names).toMatchObject({ w1: "nxopen-mcp", w2: "NX tools", w3: "nxopen-mcp", w4: "C:", u1: "a\\b", p1: "Shop" })
    expect(projects.find((p) => p.id === "w1")?.directory).toBe(nx)
    for (const id of ["w1", "w2"]) {
      const got = await rig.project(id)
      expect(got?.type === "project" && got.project.name).toBe(names[id])
    }
  })

  test("a helper's change is its chat's row: running and waiting for the helper's question", async () => {
    const got = await server({ active: ["s1"], asked: ["s2"] }).chat("s2", false)
    expect(got.type === "chat" && [got.chat.id, got.chat.running, got.chat.waiting]).toEqual(["s1", true, true])
  })

  test("a helper's helper asks, or a background helper after the turn: every list says the chat waits (#1232)", async () => {
    for (const engine of [
      server({ active: ["s1", "s2", "s5"], asked: ["s5"] }),
      server({ active: ["s2"], background: ["s1"], asked: ["s2"] }),
    ]) {
      const run = async (op: string, args: Record<string, unknown>) => (await engine.run({} as never, op, args)) as any
      const waits = (rows: { id: string; waiting?: boolean }[]) => rows.filter((x) => x.waiting).map((x) => x.id)
      expect(await engine.chat("s2", false)).toMatchObject({ chat: { id: "s1", waiting: true } })
      expect(waits((await run("sessions.list", { project: "p1" })).sessions)).toEqual(["s1"])
      expect(waits((await run("chats.list", {})).chats)).toEqual(["s1"])
    }
  })

  test("a chat whose turn is over while its background task goes says so everywhere (#1215)", async () => {
    const idle = server({ background: ["s1"] })
    const run = async (op: string, args: Record<string, unknown>) => (await idle.run({} as never, op, args)) as any
    const mark = (rows: { id: string; background?: boolean }[]) => rows.filter((x) => x.background).map((x) => x.id)
    expect(await idle.chat("s1", false)).toMatchObject({ chat: { id: "s1", running: false, background: true } })
    expect(mark((await run("sessions.list", { project: "p1" })).sessions)).toEqual(["s1"])
    expect(mark((await run("chats.list", {})).chats)).toEqual(["s1"])
    expect(await idle.state("s1")).toMatchObject({ running: false, background: true })
  })

  test("while the turn goes the chat only works; an older engine without the answer marks nothing", async () => {
    const working = await server({ active: ["s1"], background: ["s1"] }).chat("s1", false)
    expect(working.type === "chat" && [working.chat.running, working.chat.background]).toEqual([true, undefined])
    expect((await server().state("s1")).background).toBeUndefined()
  })

  test("how many background tasks a chat holds — in every list, the turn over or not; the chat names them (#1226)", async () => {
    const tasks = [1, 2].map((n) => ({
      id: `cct_${n}`,
      sessionID: "s1",
      kind: "command" as const,
      title: `Task ${n}`,
      started: n,
    }))
    for (const active of [[], ["s1"]]) {
      const engine = server({ background: ["s1"], tasks, active })
      const run = async (op: string, args: Record<string, unknown>) => (await engine.run({} as never, op, args)) as any
      const count = (rows: { id: string; backgroundTasks?: number }[]) => rows.map((x) => [x.id, x.backgroundTasks])
      expect(await engine.chat("s1", false)).toMatchObject({ chat: { backgroundTasks: 2 } })
      expect(count((await run("sessions.list", { project: "p1" })).sessions)).toContainEqual(["s1", 2])
      expect(count((await run("chats.list", {})).chats)).toContainEqual(["s1", 2])
      expect((await engine.state("s1")).backgroundTasks).toEqual(tasks)
    }
  })

  test("how many answers were not seen — in every list; the chat says up to where to mark it (#1233)", async () => {
    const viewed: unknown[] = []
    const engine = server({ unread: { count: 2, idle: 9, viewed: 4 }, viewed })
    const run = async (op: string, args: Record<string, unknown>) => (await engine.run({} as never, op, args)) as any
    const marks = (rows: { id: string; unread?: number }[]) => rows.flatMap((x) => (x.unread ? [[x.id, x.unread]] : []))
    expect(await engine.chat("s1", false)).toMatchObject({ chat: { unread: 2 } })
    expect(marks((await run("sessions.list", { project: "p1" })).sessions)).toEqual([["s1", 2]])
    expect(marks((await run("chats.list", {})).chats)).toEqual([["s1", 2]])
    expect((await engine.state("s1")).unviewed).toBe(9)
    await run("session.view", { session: "s1", idle: 9 })
    expect(viewed).toEqual([{ idle: 9 }])
    await expect(run("session.view", { session: "s1" })).rejects.toThrow()

    const seen = server({ unread: { count: 0, idle: 9, viewed: 9 } })
    expect((await seen.state("s1")).unviewed).toBeUndefined()
    expect(await seen.chat("s1", false)).not.toHaveProperty("chat.unread")
  })

  test("the phone stops a task of the chat; another chat's one is left alone (#1226)", async () => {
    const stopped: string[] = []
    const tasks = [{ id: "cct_1", sessionID: "s1", kind: "command" as const, title: "Wait", started: 1 }]
    const engine = server({ background: ["s1"], tasks, stopped })
    const stop = (session: string, id: string) => engine.run({} as never, "session.background.stop", { session, id })
    expect(await stop("s4", "cct_1")).toMatchObject({ stopped: false })
    expect(stopped).toEqual([])
    expect(await stop("s1", "cct_1")).toMatchObject({ stopped: true })
    expect(stopped).toEqual(["cct_1"])
  })

  test("a chat outside projects has no project, but stays in the home's list (one's own computer)", async () => {
    const got = await server().chat("h1", true)
    expect(got).toMatchObject({ type: "chat", chat: { id: "h1", project: null, projectID: "home" } })
    expect(got.type === "chat" && got.project?.id).toBe("home")
  })

  test("deleted, archived, archived by a mark or a side dialog — gone from the lists", async () => {
    expect(await server().chat("nope", false)).toEqual({ type: "gone", id: "nope" })
    expect(await server().chat("s3", false)).toEqual({ type: "gone", id: "s3" })
    expect(await server({ marks: { archived: ["s4"] } }).chat("s4", false)).toEqual({ type: "gone", id: "s4" })
    expect(await server({ marks: { sides: ["s4"] } }).chat("s4", false)).toEqual({ type: "gone", id: "s4" })
  })
})

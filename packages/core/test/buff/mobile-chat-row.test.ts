// #1144: строка чата, которую служба шлёт телефонам, — тот же вид, что в их списках.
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
  h1: session("h1", { projectID: "home", location: { directory: HOME } }),
}

function server(
  input: { active?: string[]; asked?: string[]; marks?: { archived?: string[]; sides?: string[] } } = {},
) {
  const call: Call = async (method, route) => {
    if (route === "/api/location") return { project: { id: "home" } }
    if (route === "/api/project")
      return [
        { id: "home", canonical: HOME, time: { updated: 2 } },
        { id: "p1", canonical: SHOP, name: "Shop", icon: { color: "blue" }, time: { updated: 3 } },
      ]
    if (route === "/api/session/active") return { data: Object.fromEntries((input.active ?? []).map((id) => [id, {}])) }
    if (route === "/api/permission/request") return { data: (input.asked ?? []).map((sessionID) => ({ sessionID })) }
    if (route === "/api/form") return { data: [] }
    if (route === "/api/rpc/buff.session-marks/get") return { output: input.marks ?? {} }
    if (route === "/api/session") return { data: Object.values(SESSIONS).filter((x) => x.projectID === "p1") }
    const id = route.match(/^\/api\/session\/(\w+)$/)?.[1]
    if (id && SESSIONS[id] && method === "GET") return { data: SESSIONS[id] }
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
        agent: "setup",
      },
    })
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

  test("a helper's change is its chat's row: running and waiting for the helper's question", async () => {
    const got = await server({ active: ["s1"], asked: ["s2"] }).chat("s2", false)
    expect(got.type === "chat" && [got.chat.id, got.chat.running, got.chat.waiting]).toEqual(["s1", true, true])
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

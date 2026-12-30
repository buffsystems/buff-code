// Web client (#969): what the machine tells about itself, chats outside projects and the one chat
// list across projects. The fake `Call` stands for the Buff Code server.
import { describe, expect, test } from "bun:test"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"
import { machineOf } from "../../src/buff/mobile/api-machine"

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
const sessions = [
  { id: "s1", projectID: "home", title: "Outside", time: { created: 1, updated: 9 } },
  { id: "s2", projectID: "p1", title: "In a project", time: { created: 2, updated: 8 } },
  { id: "s3", projectID: "home", parentID: "s1", title: "A helper", time: { created: 3, updated: 7 } },
  { id: "s4", projectID: "home", title: "Old", time: { created: 4, updated: 6, archived: 5 } },
  { id: "s5", projectID: "p1", title: "Branch", fork: { sessionID: "s2" }, time: { created: 5, updated: 5 } },
  { id: "s6", projectID: "home", title: "Put away", time: { created: 6, updated: 4 } },
  { id: "s7", projectID: "home", title: "Side talk", time: { created: 7, updated: 3 } },
]

function server() {
  const calls: Array<{ method: string; path: string; query?: Record<string, unknown>; body?: unknown }> = []
  const call: Call = async (method, route, options) => {
    calls.push({ method, path: route, query: options?.query, body: options?.body })
    if (route === "/api/location")
      return { directory: HOME, project: { id: "home", directory: HOME, canonical: HOME } }
    if (route === "/api/project")
      return [
        { id: "home", canonical: HOME, time: { updated: 2 } },
        { id: "p1", canonical: `${HOME}/projects/shop`, name: "Shop", time: { updated: 3 } },
      ]
    if (route === "/api/model")
      return { data: [{ id: "optimal", modelID: "optimal", providerID: "gw", name: "Advanced" }] }
    if (route === "/api/agent") return { data: [] }
    if (route === "/api/session" && method === "POST") return { data: { id: "new" } }
    if (route === "/api/session") {
      const wanted = options?.query?.project
      const list = sessions.filter((x) => !wanted || x.projectID === wanted)
      return options?.query?.cursor ? { data: [] } : { data: list, cursor: { next: "more" } }
    }
    // A helper that asks is at work: its turn waits for the answer.
    if (route === "/api/session/active") return { data: { s2: {}, s3: {} } }
    if (route === "/api/form")
      return { data: options?.query?.["location[directory]"] === HOME ? [{ sessionID: "s3" }] : [] }
    if (route === "/api/permission/request") return { data: [] }
    if (route === "/api/rpc/buff.session-marks/get")
      return { output: { pinned: ["s2"], archived: ["s6"], groups: [], membership: {}, sides: ["s7"] } }
    return { data: {} }
  }
  return { calls, call }
}

const machine = { home: HOME, cloud: true, limits: { uploadMaxBytes: 1000, memoryMaxChars: 500, mcpServersMax: 3, importMaxBytes: 1000 } }

describe("machine.info", () => {
  test("a cloud machine names its home, where projects live and the limits it was started with", async () => {
    const api = mobileApi(server().call, undefined, { machine })
    expect(await api.run(record, "machine.info", {})).toEqual({
      ok: true,
      api: 7,
      cloud: true,
      home: { project: "home", directory: HOME },
      projectsRoot: `${HOME}/projects`,
      improve: true,
      chatMarks: true,
      limits: { uploadMaxBytes: 1000, memoryMaxChars: 500, mcpServersMax: 3, importMaxBytes: 1000 },
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      // #1218: a new chat goes by the client's name, so its command may be repeated.
      namedChats: true,
      onceCommands: true,
    })
  })

  // R15-01: the machine's clock is the person's zone (TZ); a client shows a schedule with no zone of
  // its own by it.
  test("the machine names the time zone of its clock", async () => {
    const api = mobileApi(server().call, undefined, { machine })
    expect((await api.run(record, "machine.info", {})).zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  test("the reply names no model, provider or gateway", async () => {
    const api = mobileApi(server().call, undefined, { machine })
    expect(JSON.stringify(await api.run(record, "machine.info", {}))).not.toMatch(/model|provider|gw/i)
  })

  // #1097: a computer signed in to Buff lists the subscription's tiers as its models, named in its
  // own language; machine.info hands on both words so a client names them in the client's.
  test("a computer signed in to Buff names its tiers in both languages, with their provider", async () => {
    const base = server()
    const call: Call = async (method, route, options) =>
      route === "/api/rpc/buff.subscription/tiers"
        ? { output: { tiers: [{ id: "optimal", name: "Продвинутая", nameEn: "Advanced" }] } }
        : base.call(method, route, options)
    const local = { ...machine, cloud: false }
    const api = mobileApi(call, undefined, { machine: local })
    expect((await api.run(record, "machine.info", {})).tiers).toEqual([
      { id: "optimal", name: { ru: "Продвинутая", en: "Advanced" }, hint: { ru: "", en: "" }, provider: "buff-account" },
    ])
    // Not signed in (no tiers) or the call failed — no words: the models keep their own names.
    const none = mobileApi(base.call, undefined, { machine: local })
    expect((await none.run(record, "machine.info", {})).tiers).toBeUndefined()
    const broken: Call = async (method, route, options) => {
      if (route === "/api/rpc/buff.subscription/tiers") throw new Error("down")
      return base.call(method, route, options)
    }
    expect((await mobileApi(broken, undefined, { machine: local }).run(record, "machine.info", {})).tiers).toBeUndefined()
  })

  test("the environment decides: BUFF_CLOUD marks the cloud, BUFF_CLOUD_LIMITS carries the operator's limits", () => {
    expect(machineOf({}, HOME)).toEqual({
      home: HOME,
      cloud: false,
      // A person's own computer takes a file of any size (#1303).
      limits: { uploadMaxBytes: 0, memoryMaxChars: 8000, mcpServersMax: 10, importMaxBytes: 2 * 1024 * 1024 * 1024 },
    })
    const cloud = machineOf({ BUFF_CLOUD: "1", BUFF_CLOUD_LIMITS: '{"uploadMaxBytes":5,"mcpServersMax":0}' }, HOME)
    expect(cloud.cloud).toBe(true)
    expect(cloud.limits).toEqual({ uploadMaxBytes: 5, memoryMaxChars: 8000, mcpServersMax: 0, importMaxBytes: 2 * 1024 * 1024 * 1024 })
    // A broken or hostile value never takes the machine down: the defaults stand.
    expect(machineOf({ BUFF_CLOUD: "1", BUFF_CLOUD_LIMITS: "{oops" }, HOME).limits.uploadMaxBytes).toBe(20 * 1024 * 1024)
    expect(machineOf({ BUFF_CLOUD: "1", BUFF_CLOUD_LIMITS: '{"uploadMaxBytes":-1,"memoryMaxChars":"9"}' }, HOME).limits).toEqual({
      uploadMaxBytes: 20 * 1024 * 1024,
      memoryMaxChars: 8000,
      mcpServersMax: 10,
      importMaxBytes: 2 * 1024 * 1024 * 1024,
    })
    // #973: the import archive's limit comes the same way.
    expect(machineOf({ BUFF_CLOUD_LIMITS: '{"importMaxBytes":1048576}' }, HOME).limits.importMaxBytes).toBe(1048576)
    // #1033: a preview's side and the heaviest picture it is made of — only when the operator names them.
    expect(machineOf({ BUFF_CLOUD_LIMITS: '{"thumbSide":320,"thumbSourceMaxBytes":1048576}' }, HOME).limits).toMatchObject({
      thumbSide: 320,
      thumbSourceMaxBytes: 1048576,
    })
    expect(machineOf({ BUFF_CLOUD_LIMITS: '{"thumbSide":0}' }, HOME).limits.thumbSide).toBeUndefined()
    // #1032: how many chats one search answer may bring — the operator's number, else the engine's own.
    expect(machineOf({ BUFF_CLOUD_LIMITS: '{"searchPageMax":30}' }, HOME).limits.searchPageMax).toBe(30)
    expect(machineOf({}, HOME).limits.searchPageMax).toBeUndefined()
    // #1146: when a paste folds into a «[Текст N]» block — the operator's lines and characters, else the clients' own.
    expect(machineOf({ BUFF_CLOUD_LIMITS: '{"pasteFoldLines":5,"pasteFoldChars":400}' }, HOME).limits).toMatchObject({
      pasteFoldLines: 5,
      pasteFoldChars: 400,
    })
    expect(machineOf({}, HOME).limits.pasteFoldLines).toBeUndefined()
  })

  // #1052: the operator names the cloud tiers; the clients take the words from machine.info.
  test("BUFF_CLOUD_TIERS carries the tiers' names and hints; machine.info hands them on in the operator's order", async () => {
    const words = [
      { id: "fast", name: { ru: "Сбалансированная", en: "Balanced" }, hint: { ru: "Короткие ответы", en: "Short answers" } },
      { id: "optimal", name: { ru: "Продвинутая", en: "Advanced" }, hint: { ru: "", en: "" } },
    ]
    const cloud = machineOf({ BUFF_CLOUD: "1", BUFF_CLOUD_TIERS: JSON.stringify(words) }, HOME)
    expect(cloud.tiers).toEqual(words)
    const api = mobileApi(server().call, undefined, { machine: cloud })
    expect((await api.run(record, "machine.info", {})).tiers).toEqual(words)
    // Nothing sent, broken or not a list — no tiers; a broken entry is left out, the rest stand.
    expect(machineOf({}, HOME).tiers).toBeUndefined()
    expect(machineOf({ BUFF_CLOUD_TIERS: "{oops" }, HOME).tiers).toBeUndefined()
    expect(machineOf({ BUFF_CLOUD_TIERS: '{"id":"fast"}' }, HOME).tiers).toBeUndefined()
    const mixed = [words[0], { id: "strong", name: { ru: 7 } }, { name: { ru: "x", en: "x" } }]
    expect(machineOf({ BUFF_CLOUD_TIERS: JSON.stringify(mixed) }, HOME).tiers).toEqual([words[0]])
    // A missing hint or English name: the hint is empty, the English name is the Russian one.
    const bare = [{ id: "genius", name: { ru: "Гениальная" } }]
    expect(machineOf({ BUFF_CLOUD_TIERS: JSON.stringify(bare) }, HOME).tiers).toEqual([
      { id: "genius", name: { ru: "Гениальная", en: "Гениальная" }, hint: { ru: "", en: "" } },
    ])
    expect(JSON.stringify(await api.run(record, "machine.info", {}))).not.toMatch(/model|provider|gw/i)
  })
})

describe("a chat outside projects", () => {
  test("session.new without a project starts in the machine's home — on one's own computer (#1049)", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine: { ...machine, cloud: false } })
    expect(await api.run(record, "session.new", { model: "gw/optimal", prompt: "hi" })).toEqual({
      ok: true,
      session: { id: "new" },
    })
    const created = calls.find((c) => c.method === "POST" && c.path === "/api/session")
    expect((created?.body as { location: unknown }).location).toEqual({ directory: HOME })
  })

  test("session.new with a project still demands a known one — as old phones send it", async () => {
    const api = mobileApi(server().call, undefined, { machine })
    await expect(api.run(record, "session.new", { project: "nope", model: "gw/optimal", lang: "en" })).rejects.toThrow(
      "No such project on this machine",
    )
    expect(await api.run(record, "session.new", { project: "p1", model: "gw/optimal" })).toMatchObject({ ok: true })
  })

  test("models and agents are listed for the home when no project is named", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    expect(await api.run(record, "models.list", {})).toMatchObject({ ok: true, default: "gw/optimal" })
    expect(calls.find((c) => c.path === "/api/model")?.query).toEqual({ "location[directory]": HOME })
  })
})

// #1049 + #1051: on a cloud machine a chat outside projects lives in its own folder — its own
// project for the engine. The model a new such chat starts with is the last such chat's, wherever
// its folder is — not the last chat of the home alone, which no new chat reaches any more.
describe("the default model of a new chat outside projects on a cloud machine", () => {
  const CHAT = `${HOME}/chats/2026-12-01-abc123`
  const made = [
    { id: "n3", projectID: "p1", model: { id: "strong", providerID: "gw" }, time: { created: 3, updated: 30 } },
    { id: "n2", projectID: "c1", model: { id: "fast", providerID: "gw" }, time: { created: 2, updated: 20 } },
    { id: "n1", projectID: "home", model: { id: "optimal", providerID: "gw" }, time: { created: 1, updated: 10 } },
  ]
  const call: Call = async (method, route, options) => {
    if (route === "/api/location") return { directory: HOME, project: { id: "home", directory: HOME, canonical: HOME } }
    if (route === "/api/project")
      return [
        { id: "home", canonical: HOME, time: { updated: 1 } },
        { id: "c1", canonical: CHAT, time: { updated: 2 } },
        { id: "p1", canonical: `${HOME}/projects/shop`, name: "Shop", time: { updated: 3 } },
      ]
    if (route === "/api/model")
      return { data: ["fast", "optimal", "strong"].map((id) => ({ id, modelID: id, providerID: "gw", name: id })) }
    if (route === "/api/agent") return { data: [{ id: "build" }, { id: "plan" }] }
    if (route === "/api/session" && method === "GET") {
      const wanted = options?.query?.project
      return { data: made.filter((x) => !wanted || x.projectID === wanted) }
    }
    return { data: {} }
  }

  test("it is the last chat outside projects — in the home or in any chat folder", async () => {
    const api = mobileApi(call, undefined, { machine })
    expect(await api.run(record, "models.list", {})).toMatchObject({ default: "gw/fast" })
    // A project keeps its own last chat's model.
    expect(await api.run(record, "models.list", { project: "p1" })).toMatchObject({ default: "gw/strong" })
  })

  test("on one's own computer it stays the last chat of the home", async () => {
    const api = mobileApi(call, undefined, { machine: { ...machine, cloud: false } })
    expect(await api.run(record, "models.list", {})).toMatchObject({ default: "gw/optimal" })
  })
})

describe("chats.list", () => {
  test("all chats in one list: the project is null outside projects; helpers, archived and side talks are left out", async () => {
    const api = mobileApi(server().call, undefined, { machine })
    expect(await api.run(record, "chats.list", { limit: 50 })).toEqual({
      ok: true,
      chats: [
        { id: "s1", title: "Outside", project: null, created: 1, updated: 9, running: false, waiting: true },
        { id: "s2", title: "In a project", project: "p1", created: 2, updated: 8, running: true, pinned: true, pinOrder: 0 },
        { id: "s5", title: "Branch", project: "p1", created: 5, updated: 5, running: false, branchOf: "s2" },
      ],
      marked: [],
      cursor: "more",
    })
  })

  // #1241: a pinned chat or one with its own icon is there at once, however long ago it was written in.
  // It comes beside the page: by the page's dates a client tells which chats are deleted.
  test("pinned chats and those with their own icon that are off the page come beside it", async () => {
    const icon = { type: "emoji", emoji: "🔥" } as const
    const old: Record<string, object> = {
      p9: { id: "p9", projectID: "p1", title: "Long ago", time: { created: 1, updated: 2 } },
      i9: { id: "i9", projectID: "home", title: "Fire", time: { created: 1, updated: 1 } },
      gone: { id: "gone", projectID: "home", title: "Archived", time: { created: 1, updated: 1, archived: 2 } },
    }
    const call: Call = async (method, route, options) => {
      if (route === "/api/rpc/buff.session-marks/get")
        return { output: { pinned: ["p9", "s2", "lost"], archived: [], groups: [], membership: {}, icons: { i9: icon, gone: icon, s1: icon } } }
      const id = route.match(/^\/api\/session\/(p9|i9|gone|lost)$/)?.[1]
      if (id === "lost") throw new Error("404")
      if (id) return { data: old[id] }
      return server().call(method, route, options)
    }
    const api = mobileApi(call, undefined, { machine })
    const got = await api.run(record, "chats.list", {})
    expect(got.marked).toEqual([
      { id: "p9", title: "Long ago", project: "p1", created: 1, updated: 2, running: false, pinned: true, pinOrder: 0 },
      { id: "i9", title: "Fire", project: null, created: 1, updated: 1, running: false, icon },
    ])
    expect((got.chats as { id: string; icon?: unknown }[]).find((c) => c.id === "s1")?.icon).toEqual(icon)
    // The next page and one project's chats bring only themselves.
    expect((await api.run(record, "chats.list", { cursor: "more" })).marked).toBeUndefined()
    expect((await api.run(record, "chats.list", { project: "p1" })).marked).toBeUndefined()
  })

  // #1080: asking a folder what waits there opens it whole — its watchers and every connection.
  // A chat that waits for the person is at work, so only folders with a working chat are asked:
  // a list of a hundred chats, each in its own folder, opens none of the idle ones.
  test("only the folders of working chats are asked what waits for the person", async () => {
    const CHATS = ["a", "b", "c"].map((x) => `${HOME}/chats/2026-12-0${x}`)
    const rows = [
      { id: "idle", projectID: "ca", title: "Idle", time: { created: 1, updated: 9 } },
      { id: "busy", projectID: "cb", title: "Busy", time: { created: 2, updated: 8 } },
      { id: "helper", projectID: "cc", parentID: "top", title: "Helper", time: { created: 3, updated: 7 } },
      { id: "top", projectID: "cc", title: "Top", time: { created: 3, updated: 6 } },
    ]
    const asked: string[] = []
    const call: Call = async (method, route, options) => {
      const directory = String(options?.query?.["location[directory]"])
      if (route === "/api/project")
        return [
          { id: "home", canonical: HOME, time: { updated: 1 } },
          ...["ca", "cb", "cc"].map((id, i) => ({ id, canonical: CHATS[i], time: { updated: 2 } })),
        ]
      if (route === "/api/session" && method === "GET") return { data: rows }
      if (route === "/api/session/active") return { data: { busy: {}, helper: {} } }
      if (route === "/api/permission/request" || route === "/api/form") asked.push(`${route} ${directory}`)
      if (route === "/api/form") return { data: directory === CHATS[2] ? [{ sessionID: "helper" }] : [] }
      if (route === "/api/permission/request") return { data: [] }
      return server().call(method, route, options)
    }
    const api = mobileApi(call, undefined, { machine })
    const got = (await api.run(record, "chats.list", {})) as unknown as { chats: { id: string; waiting?: boolean }[] }
    expect(got.chats.map((c) => [c.id, c.waiting ?? false])).toEqual([
      ["idle", false],
      ["busy", false],
      ["top", true],
    ])
    expect(asked.toSorted()).toEqual(
      [CHATS[1], CHATS[2]].flatMap((d) => [`/api/form ${d}`, `/api/permission/request ${d}`]).toSorted(),
    )
  })

  test("project: null asks for chats outside projects only; an id — for that project's", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    const outside = (await api.run(record, "chats.list", { project: null })) as unknown as { chats: { id: string }[] }
    expect(outside.chats.map((c) => c.id)).toEqual(["s1"])
    expect(calls.findLast((c) => c.path === "/api/session")?.query?.project).toBe("home")
    const inside = (await api.run(record, "chats.list", { project: "p1" })) as unknown as { chats: { id: string }[] }
    expect(inside.chats.map((c) => c.id)).toEqual(["s2", "s5"])
    await expect(api.run(record, "chats.list", { project: "nope", lang: "en" })).rejects.toThrow("No such project on this machine")
  })

  test("archived: true lists what was put away — by the engine's mark or the person's", async () => {
    const api = mobileApi(server().call, undefined, { machine })
    const got = (await api.run(record, "chats.list", { archived: true })) as unknown as { chats: { id: string }[] }
    expect(got.chats.map((c) => c.id)).toEqual(["s4", "s6"])
  })

  // #1219: the archived are spread over all the chats — a page of the engine without them is not the end.
  test("the archive is read past the pages that hold none of it", async () => {
    const pages: Record<string, unknown> = {
      "": { data: [sessions[0]], cursor: { next: "p2" } },
      p2: { data: [sessions[1]], cursor: { next: "p3" } },
      p3: { data: [sessions[5]], cursor: { next: "p4" } },
      p4: { data: [], cursor: {} },
    }
    const { call } = server()
    const api = mobileApi(
      async (method, route, options) =>
        route === "/api/session" ? pages[String(options?.query?.cursor ?? "")] : call(method, route, options),
      undefined,
      { machine },
    )
    const got = (await api.run(record, "chats.list", { archived: true })) as unknown as { chats: { id: string }[] }
    expect(got.chats.map((c) => c.id)).toEqual(["s6"])
    expect(got).not.toHaveProperty("cursor")
  })

  // #1219: what the window put away leaves the project's own list and its count too.
  test("sessions.list and the project's count leave out the archived and the side talks", async () => {
    const api = mobileApi(server().call, undefined, { machine: { ...machine, cloud: false } })
    const got = (await api.run(record, "sessions.list", { project: "home" })) as unknown as { sessions: { id: string }[] }
    expect(got.sessions.map((s) => s.id)).toEqual(["s1"])
    const { projects } = (await api.run(record, "projects.list", {})) as unknown as {
      projects: { id: string; sessions: number }[]
    }
    expect(projects.find((p) => p.id === "home")?.sessions).toBe(1)
  })

  test("the next page goes by the cursor", async () => {
    const { calls, call } = server()
    const api = mobileApi(call, undefined, { machine })
    expect(await api.run(record, "chats.list", { cursor: "more", limit: 10 })).toEqual({ ok: true, chats: [] })
    expect(calls.findLast((c) => c.path === "/api/session")?.query).toMatchObject({ cursor: "more", limit: 10 })
  })
})

// #1092: a message sent while the cloud machine slept is kept by the backend, which names its chat;
// once the machine is up the chat-worker hands it over through `deliver` — the same new chat as
// `session.new` makes, under the backend's id. Over the relay a client cannot name the id.
import { describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { RefusalError, type DeviceRecord } from "@buff/mobile-protocol"
import { mobileApi, type Call } from "../../src/buff/mobile/api"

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
const ID = "ses_0123456789abBackendNamed"

async function setup(existing: string[] = [], delivered: string[] = [], present: string[] = []) {
  const home = await mkdtemp(path.join(os.tmpdir(), "buff-1092-"))
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const call: Call = async (method, route, options) => {
    calls.push({ method, path: route, body: options?.body })
    const at = options?.query?.["location[directory]"]
    if (route === "/api/location") return { project: { id: `c-${path.basename(String(at))}`, canonical: at } }
    if (route === "/api/project") return []
    if (route === "/api/model") return { data: [{ id: "fast", modelID: "fast", providerID: "gw", name: "Balanced" }] }
    if (route === "/api/agent") return { data: [] }
    if (route === "/api/session" && method === "POST")
      return { data: { id: (options?.body as { id?: string }).id ?? "engine-named" } }
    if (/\/message\/[^/]+$/.test(route)) {
      if (present.includes(route)) return { data: {} }
      throw new Error(`GET ${route} → 404 message not found`)
    }
    if (route.endsWith("/message") && method === "GET")
      return { data: delivered.map((command, i) => ({ id: `m${i}`, type: "user", text: "x", metadata: { command } })) }
    if (route === "/api/session/active") return { data: {} }
    if (route.startsWith("/api/session/") && method === "GET" && route.split("/").length === 4) {
      const id = route.split("/")[3]
      if (existing.includes(id)) return { data: { id } }
      throw new Error(`GET ${route} → 404 session not found`)
    }
    return { data: {} }
  }
  const api = mobileApi(call, undefined, { machine: { home, cloud: true, limits } })
  return { calls, api }
}

const posts = (calls: Array<{ method: string; path: string; body?: unknown }>, route: string) =>
  calls.filter((c) => c.method === "POST" && c.path === route)

describe("deliver (#1092)", () => {
  test("makes the chat under the backend's id and sends the message into it", async () => {
    const { calls, api } = await setup()
    expect(await api.deliver(record, ID, { model: "gw/fast", prompt: "Привет", mode: "full", origin: "web" })).toEqual({
      session: { id: ID },
      existed: false,
    })
    expect((posts(calls, "/api/session")[0]?.body as { id?: string }).id).toBe(ID)
    expect(posts(calls, `/api/session/${ID}/prompt`)).toHaveLength(1)
    expect((posts(calls, `/api/session/${ID}/prompt`)[0]?.body as { text: string }).text).toBe("Привет")
  })

  test("a second delivery of the same chat makes nothing and sends nothing again", async () => {
    const { calls, api } = await setup([ID])
    expect(await api.deliver(record, ID, { model: "gw/fast", prompt: "Привет" })).toEqual({
      session: { id: ID },
      existed: true,
    })
    expect(posts(calls, "/api/session")).toHaveLength(0)
    expect(posts(calls, `/api/session/${ID}/prompt`)).toHaveLength(0)
  })

  test("over the relay a client cannot name the chat's id", async () => {
    const { calls, api } = await setup()
    await api.run(record, "session.new", { model: "gw/fast", prompt: "hi", id: ID, session: ID })
    expect((posts(calls, "/api/session")[0]?.body as { id?: string }).id).toBeUndefined()
  })
})

describe("a new chat the phone named (#1218)", () => {
  const CHAT = "ses_0123456789abPhoneNamedChat"
  const args = { model: "gw/fast", prompt: "Привет", chat: CHAT }

  test("is made under that name, its first message named after it", async () => {
    const { calls, api } = await setup()
    expect(await api.run(record, "session.new", args)).toMatchObject({ ok: true, session: { id: CHAT } })
    expect((posts(calls, "/api/session")[0]?.body as { id?: string }).id).toBe(CHAT)
    // The server takes a message of one name once.
    expect((posts(calls, `/api/session/${CHAT}/prompt`)[0]?.body as { id?: string }).id).toBe(
      "msg_0123456789abPhoneNamedChat",
    )
  })

  test("a repeat while it is being made waits for the same chat", async () => {
    const { calls, api } = await setup()
    const both = await Promise.all([api.run(record, "session.new", args), api.run(record, "session.new", args)])
    expect(both).toMatchObject([{ session: { id: CHAT } }, { session: { id: CHAT } }])
    expect(posts(calls, "/api/session")).toHaveLength(1)
    expect(posts(calls, `/api/session/${CHAT}/prompt`)).toHaveLength(1)
  })

  test("a repeat after it was made answers with it: the files may be gone, nothing is sent again", async () => {
    const { calls, api } = await setup([], [], [`/api/session/${CHAT}/message/msg_0123456789abPhoneNamedChat`])
    const again = { ...args, attachments: [{ upload_id: "gone" }] }
    expect(await api.run(record, "session.new", again)).toMatchObject({ ok: true, session: { id: CHAT } })
    expect(posts(calls, `/api/session/${CHAT}/prompt`)).toHaveLength(0)
  })

  test("a refused creation can be tried again; a foreign name is refused", async () => {
    const { calls, api } = await setup()
    await expect(api.run(record, "session.new", { ...args, attachments: [{ upload_id: "gone" }] })).rejects.toBeInstanceOf(
      RefusalError,
    )
    await api.run(record, "session.new", args)
    expect(posts(calls, `/api/session/${CHAT}/prompt`)).toHaveLength(1)
    await expect(api.run(record, "session.new", { ...args, chat: "../x" })).rejects.toBeInstanceOf(RefusalError)
  })
})

describe("deliver a message into a chat the machine already has (#1092)", () => {
  const CMD = "cmd_0123456789abBackendNamed"
  const CHAT = "ses_existing"

  test("sends the message into that chat, marked with the backend's command", async () => {
    const { calls, api } = await setup([CHAT])
    expect(await api.deliver(record, CMD, { kind: "prompt", session: CHAT, text: "Ещё вопрос" })).toEqual({
      session: { id: CHAT },
      existed: false,
    })
    const sent = posts(calls, `/api/session/${CHAT}/prompt`)
    expect(sent).toHaveLength(1)
    expect((sent[0]?.body as { text: string; metadata: { command?: string } }).text).toBe("Ещё вопрос")
    expect((sent[0]?.body as { metadata: { command?: string } }).metadata.command).toBe(CMD)
  })

  test("a chat the machine does not have is refused, not retried", async () => {
    const { calls, api } = await setup([])
    // A refusal, in the person's words: the chat-worker marks it failed instead of retrying.
    await expect(api.deliver(record, CMD, { kind: "prompt", session: CHAT, text: "Ещё вопрос" })).rejects.toBeInstanceOf(
      RefusalError,
    )
    expect(posts(calls, `/api/session/${CHAT}/prompt`)).toHaveLength(0)
  })

  test("a message already sent under that command is not sent again", async () => {
    const { calls, api } = await setup([CHAT], [CMD])
    expect(await api.deliver(record, CMD, { kind: "prompt", session: CHAT, text: "Ещё вопрос" })).toEqual({
      session: { id: CHAT },
      existed: true,
    })
    expect(posts(calls, `/api/session/${CHAT}/prompt`)).toHaveLength(0)
  })
})

describe("deliver with files the backend kept (#1092)", () => {
  test("the files reach the new chat's message as the phone's uploads would", async () => {
    const { calls, api } = await setup()
    await api.deliver(record, ID, {
      model: "gw/fast",
      prompt: "Что в файле?",
      files: [{ name: "заметка.txt", mime: "text/plain", data: "aGkK" }],
    })
    const body = posts(calls, `/api/session/${ID}/prompt`)[0]?.body as { files?: { uri: string; name: string }[] }
    expect(body.files).toEqual([{ uri: "data:text/plain;base64,aGkK", name: "заметка.txt" }])
  })

  test("and a message into an existing chat carries them too", async () => {
    const { calls, api } = await setup(["ses_existing"])
    await api.deliver(record, "cmd_x", {
      kind: "prompt",
      session: "ses_existing",
      text: "И это",
      files: [{ name: "a.png", mime: "image/png", data: "iVBO" }],
    })
    const body = posts(calls, "/api/session/ses_existing/prompt")[0]?.body as { files?: { uri: string }[] }
    expect(body.files?.[0]?.uri).toBe("data:image/png;base64,iVBO")
  })

  // A kept message with a gateway file too: the gateway file is not dropped for the kept one. This
  // machine has no file door, so taking it is refused — the message is never sent without it.
  test("a kept message does not drop its gateway file for the kept one", async () => {
    const { calls, api } = await setup(["ses_existing"])
    const got = await api
      .deliver(record, "cmd_g", {
        kind: "prompt",
        session: "ses_existing",
        text: "x",
        attachments: [{ file_id: "f1", name: "a.png", mime: "image/png" }],
        files: [{ name: "t.txt", mime: "text/plain", data: "YQ==" }],
      })
      .then(
        () => null,
        (e: unknown) => String(e),
      )
    expect(got).toMatch(/Файл не догрузился|did not upload/)
    expect(posts(calls, "/api/session/ses_existing/prompt")).toHaveLength(0)
  })

  // #1146: a kept file keeps the mark that stands for it in the text — it reaches the model labelled.
  test("a kept file's mark becomes its mention", async () => {
    const { calls, api } = await setup(["ses_existing"])
    await api.deliver(record, "cmd_m", {
      kind: "prompt",
      session: "ses_existing",
      text: "Что на [Картинка 1]?",
      files: [{ name: "a.png", mime: "image/png", data: "iVBO", mark: "[Картинка 1]" }],
    })
    const body = posts(calls, "/api/session/ses_existing/prompt")[0]?.body as { files?: { mention?: unknown }[] }
    expect(body.files?.[0]?.mention).toEqual({ start: 7, end: 19, text: "[Картинка 1]" })
  })
})

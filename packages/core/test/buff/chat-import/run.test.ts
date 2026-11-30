import { describe, expect, test } from "bun:test"
import type { BuffChatImport } from "@opencode/schema/buff-chat-import"
import { ChatImportRun } from "../../../src/buff/chat-import/index"
import { fakeArchive } from "./fake-archive"

const claude = (n: number, project?: string) => ({
  uuid: `k${n}`,
  name: `Чат ${n}`,
  ...(project ? { project_uuid: project } : {}),
  chat_messages: [
    {
      sender: "human",
      text: `вопрос ${n}`,
      attachments: n === 1 ? [{ file_name: "a.txt", extracted_content: "текст" }] : [],
    },
    { sender: "assistant", text: `ответ ${n}` },
  ],
})

function rig(files: Record<string, unknown>, known: string[] = []) {
  const saved: BuffChatImport.Import[] = []
  const sessions: { title?: string; directory: string; files: number }[] = []
  const projects: string[] = []
  const deps: ChatImportRun.Deps = {
    open: async () => ({ ...fakeArchive(files), close: async () => undefined }),
    known: async () => new Set(known),
    project: async ({ key, name }) => {
      projects.push(name)
      return { id: `prj_${key}`, name, directory: `/home/u/projects/${key}`, created: true }
    },
    home: "/home/u",
    saveFile: async (_id, chat, name) => `/data/${chat}/${name}`,
    importSession: async (data) => {
      const user = data.messages.find((m) => m.type === "user")
      sessions.push({
        title: data.info.title,
        directory: data.info.location.directory,
        files: user?.type === "user" ? (user.files?.length ?? 0) : 0,
      })
      return data.info.id
    },
    addNotes: async (_id, notes) => notes.map((_, i) => `n${i}`),
    save: async (record) => void saved.push(record),
    t: (text, params) => Object.entries(params ?? {}).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), text),
    now: () => 1,
  }
  return { deps, saved, sessions, projects }
}

describe("ход импорта (#973)", () => {
  test("чаты по проектам и личные, файл вложения, память, итог", async () => {
    const r = rig({
      "conversations.json": [claude(1, "p1"), claude(2), claude(3, "p1")],
      "projects.json": [
        { uuid: "p1", name: "Доклады", prompt_template: "Кратко", docs: [] },
        { uuid: "p2", name: "Пустой", docs: [] },
      ],
      "memories.json": [{ conversations_memory: "Живёт в Казани" }],
    })
    const done = await ChatImportRun.run(r.deps, ChatImportRun.fresh("imp1", "export.zip", 0), "/tmp/x.zip")
    expect(done).toMatchObject({
      state: "done",
      source: "claude",
      total: 3,
      passed: 3,
      imported: 3,
      skipped: 0,
      personal: 1,
      memory: 1,
    })
    expect(done.projects).toEqual([
      { id: "prj_p1", name: "Доклады", directory: "/home/u/projects/p1", created: true, unnamed: false, chats: 2 },
    ])
    // Проект без инструкций, документов и чатов не заводится.
    expect(r.projects).toEqual(["Доклады"])
    expect(r.sessions).toEqual([
      { title: "Чат 1", directory: "/home/u/projects/p1", files: 1 },
      { title: "Чат 2", directory: "/home/u", files: 0 },
      { title: "Чат 3", directory: "/home/u/projects/p1", files: 0 },
    ])
  })

  test("повторный импорт пропускает пришедшие чаты", async () => {
    const r = rig({ "conversations.json": [claude(1), claude(2)] }, ["k1"])
    const done = await ChatImportRun.run(r.deps, ChatImportRun.fresh("imp2", "export.zip", 0), "/x")
    expect(done).toMatchObject({ imported: 1, skipped: 1 })
  })

  test("проект ChatGPT без имени — «ChatGPT — проект N»", async () => {
    const conv = (id: string, project: string) => ({
      id,
      current_node: "n",
      conversation_template_id: project,
      mapping: {
        n: {
          id: "n",
          parent: null,
          children: [],
          message: { author: { role: "user" }, content: { content_type: "text", parts: ["hi"] } },
        },
      },
    })
    const r = rig({ "conversations.json": [conv("a", "g-p-1"), conv("b", "g-p-2"), conv("c", "g-p-1")] })
    const done = await ChatImportRun.run(r.deps, ChatImportRun.fresh("imp3", "e.zip", 0), "/x")
    expect(done.projects.map((p) => [p.name, p.unnamed, p.chats])).toEqual([
      ["ChatGPT — project 1", true, 2],
      ["ChatGPT — project 2", true, 1],
    ])
  })

  test("чужой файл — импорт не удался, причина словами", async () => {
    const r = rig({ "notes.json": { a: 1 } })
    const done = await ChatImportRun.run(r.deps, ChatImportRun.fresh("imp4", "notes.json", 0), "/x")
    expect(done.state).toBe("failed")
    expect(done.error).toBe("This file is not a chat export of ChatGPT, Claude, DeepSeek or Grok")
    expect(r.saved.at(-1)?.state).toBe("failed")
  })
})

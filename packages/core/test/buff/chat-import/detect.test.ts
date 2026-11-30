import { describe, expect, test } from "bun:test"
import { ChatImportDetect } from "../../../src/buff/chat-import/index"
import { fakeArchive } from "./fake-archive"

const chatgpt = [
  {
    id: "c",
    current_node: "n",
    mapping: {
      n: {
        id: "n",
        parent: null,
        children: [],
        message: { author: { role: "user" }, content: { content_type: "text", parts: ["hi"] } },
      },
    },
  },
]
const claude = [{ uuid: "k", chat_messages: [{ sender: "human", text: "hi" }] }]
const deepseek = [
  {
    id: "d",
    mapping: {
      n: { id: "n", parent: null, children: [], message: { fragments: [{ type: "REQUEST", content: "hi" }] } },
    },
  },
]

describe("какой сервис выгрузил архив (#973)", () => {
  test.each([
    ["chatgpt", { "conversations.json": chatgpt, "chat.html": "" }],
    ["chatgpt", { "conversations-000.json": chatgpt }],
    ["claude", { "conversations.json": claude, "users.json": [] }],
    ["deepseek", { "conversations.json": deepseek }],
    [
      "deepseek",
      {
        "manifest.json": {},
        "chat_sessions/a.json": { id: "a", messages: [{ id: 1, fragments: [{ type: "REQUEST", content: "hi" }] }] },
      },
    ],
    [
      "grok",
      {
        "x/prod-grok-backend.json": {
          conversations: [{ conversation: { id: "g" }, responses: [{ response: { sender: "human", message: "hi" } }] }],
        },
      },
    ],
  ] as const)("%s", async (source, files) => {
    const parsed = await ChatImportDetect.parseArchive(fakeArchive(files))
    expect(parsed.source).toBe(source)
    expect(parsed.chats.length).toBe(1)
  })

  test("чужой файл — понятный отказ", async () => {
    await expect(ChatImportDetect.parseArchive(fakeArchive({ "notes.json": { a: 1 } }))).rejects.toThrow(
      "not a chat export",
    )
    await expect(ChatImportDetect.parseArchive(fakeArchive({ "photo.png": new Uint8Array([1]) }))).rejects.toThrow(
      "not a chat export",
    )
  })
})

import { describe, expect, test } from "bun:test"
import { ChatImportChatGPT } from "../../../src/buff/chat-import/index"
import { fakeArchive } from "./fake-archive"

const node = (id: string, parent: string | null, children: string[], message: unknown) => ({
  id,
  parent,
  children,
  message,
})
const msg = (role: string, content: unknown, extra: Record<string, unknown> = {}) => ({
  author: { role },
  create_time: 1_700_000_000.5,
  content,
  metadata: {},
  ...extra,
})

// Чат с правкой: первый вопрос переписан, видимая ветвь — вторая.
const conversation = {
  id: "c1",
  title: "Отпуск",
  create_time: 1_700_000_000,
  update_time: 1_700_000_100,
  conversation_template_id: "g-p-abc",
  current_node: "a2",
  mapping: {
    root: node("root", null, ["sys"], null),
    sys: node("sys", "root", ["ctx"], msg("system", { content_type: "text", parts: [""] })),
    ctx: node(
      "ctx",
      "sys",
      ["u1", "u2"],
      msg("user", {
        content_type: "user_editable_context",
        user_profile: "Я врач из Казани",
        user_instructions: "Отвечай кратко",
      }),
    ),
    u1: node("u1", "ctx", ["a1"], msg("user", { content_type: "text", parts: ["старый вопрос"] })),
    a1: node("a1", "u1", [], msg("assistant", { content_type: "text", parts: ["старый ответ"] })),
    u2: node(
      "u2",
      "ctx",
      ["t2"],
      msg("user", {
        content_type: "multimodal_text",
        parts: [{ content_type: "image_asset_pointer", asset_pointer: "file-service://file-Pic1" }, "Куда поехать?"],
      }),
    ),
    t2: node(
      "t2",
      "u2",
      ["x2"],
      msg("assistant", { content_type: "thoughts", thoughts: [{ summary: "Думаю", content: "о море" }] }),
    ),
    x2: node("x2", "t2", ["a2"], msg("tool", { content_type: "execution_output", text: "служебное" })),
    a2: node(
      "a2",
      "x2",
      [],
      msg("assistant", { content_type: "text", parts: ["В Сочи"] }, { metadata: { model_slug: "gpt-5" } }),
    ),
  },
}

describe("выгрузка ChatGPT (#973)", () => {
  test("видимая ветвь, рассуждение, картинка из архива, проект и личные инструкции", async () => {
    const archive = fakeArchive({ "conversations.json": [conversation], "file-Pic1-photo.png": new Uint8Array([1]) })
    const parsed = await ChatImportChatGPT.parse(archive, [conversation])
    expect(parsed.source).toBe("chatgpt")
    expect(parsed.memory).toEqual(["Я врач из Казани", "Отвечай кратко"])
    expect(parsed.projects).toEqual([{ key: "g-p-abc", docs: [] }])
    expect(parsed.missing).toEqual({ pictures: 0, files: 0 })
    expect(parsed.chats).toEqual([
      {
        key: "c1",
        title: "Отпуск",
        created: 1_700_000_000_000,
        updated: 1_700_000_100_000,
        project: "g-p-abc",
        messages: [
          {
            role: "user",
            text: "Куда поехать?",
            time: 1_700_000_000_500,
            files: [{ name: "file-Pic1-photo.png", entry: "file-Pic1-photo.png" }],
          },
          { role: "assistant", text: "В Сочи", thinking: "Думаю\nо море", time: 1_700_000_000_500, model: "gpt-5" },
        ],
      },
    ])
  })

  test("картинки нет в архиве — она в счёте недостающего", async () => {
    const parsed = await ChatImportChatGPT.parse(fakeArchive({}), [conversation])
    expect(parsed.missing.pictures).toBe(1)
    expect(parsed.chats[0]?.messages[0]?.files).toBeUndefined()
  })

  test("без current_node — ветвь по последним детям", async () => {
    const parsed = await ChatImportChatGPT.parse(fakeArchive({}), [{ ...conversation, current_node: undefined }])
    expect(parsed.chats[0]?.messages.map((m) => m.text)).toEqual(["Куда поехать?", "В Сочи"])
  })

  test("узнаётся по дереву mapping; файлы переписки — и частями", () => {
    expect(ChatImportChatGPT.looksLike([conversation])).toBe(true)
    expect(ChatImportChatGPT.looksLike([{ uuid: "x", chat_messages: [] }])).toBe(false)
    expect(
      ChatImportChatGPT.conversationFiles(["a/conversations-001.json", "conversations-000.json", "chat.html"]),
    ).toEqual(["a/conversations-001.json", "conversations-000.json"])
  })
})

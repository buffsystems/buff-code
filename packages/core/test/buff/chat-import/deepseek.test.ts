import { describe, expect, test } from "bun:test"
import { ChatImportDeepSeek } from "../../../src/buff/chat-import/index"
import { fakeArchive } from "./fake-archive"

describe("выгрузка DeepSeek (#973)", () => {
  test("старый вид: mapping с фрагментами, повтор ответа — последняя ветвь", async () => {
    const conv = {
      id: "d1",
      title: "Бюджет",
      inserted_at: "2026-02-01T09:00:00Z",
      updated_at: "2026-02-01T09:05:00Z",
      mapping: {
        root: { id: "root", parent: null, children: ["1"], message: null },
        "1": {
          id: "1",
          parent: "root",
          children: ["2", "3"],
          message: { inserted_at: "2026-02-01T09:00:00Z", fragments: [{ type: "REQUEST", content: "Составь бюджет" }] },
        },
        "2": { id: "2", parent: "1", children: [], message: { fragments: [{ type: "RESPONSE", content: "старый" }] } },
        "3": {
          id: "3",
          parent: "1",
          children: [],
          message: {
            model: "deepseek-reasoner",
            fragments: [
              { type: "THINK", content: "Доходы и расходы" },
              { type: "SEARCH", results: [] },
              { type: "RESPONSE", content: "Таблица" },
            ],
          },
        },
      },
    }
    expect(ChatImportDeepSeek.looksLike([conv])).toBe(true)
    const parsed = await ChatImportDeepSeek.parse(fakeArchive({}), [conv])
    expect(parsed.chats[0]?.messages).toEqual([
      { role: "user", text: "Составь бюджет", time: Date.parse("2026-02-01T09:00:00Z") },
      { role: "assistant", text: "Таблица", thinking: "Доходы и расходы", model: "deepseek-reasoner" },
    ])
  })

  test("новый вид: файл на чат, current_message_id, картинка из архива", async () => {
    const archive = fakeArchive({
      "manifest.json": { export_format_version: 3 },
      "chat_session_index.json": [],
      "chat_sessions/s1.json": {
        id: "s1",
        title: "Фото",
        current_message_id: 3,
        inserted_at: 1_760_000_000,
        messages: [
          {
            id: 1,
            parent_id: null,
            role: "USER",
            fragments: [
              { type: "REQUEST", content: "Что на фото?" },
              { type: "FILE", file_name: "a.jpg", is_image: true, export_path: "chat_sessions/s1_files/a.jpg" },
            ],
          },
          { id: 2, parent_id: 1, role: "ASSISTANT", fragments: [{ type: "RESPONSE", content: "старый" }] },
          { id: 3, parent_id: 1, role: "ASSISTANT", fragments: [{ type: "RESPONSE", content: "Кот" }] },
        ],
      },
      "chat_sessions/s1_files/a.jpg": new Uint8Array([1]),
    })
    expect(ChatImportDeepSeek.isSessionExport(archive.names())).toBe(true)
    const parsed = await ChatImportDeepSeek.parse(archive)
    expect(parsed.chats).toEqual([
      {
        key: "s1",
        title: "Фото",
        created: 1_760_000_000_000,
        updated: 1_760_000_000_000,
        messages: [
          { role: "user", text: "Что на фото?", files: [{ name: "a.jpg", entry: "chat_sessions/s1_files/a.jpg" }] },
          { role: "assistant", text: "Кот" },
        ],
      },
    ])
  })
})

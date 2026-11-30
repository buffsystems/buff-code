import { describe, expect, test } from "bun:test"
import { ChatImportClaude } from "../../../src/buff/chat-import/index"

const conversation = {
  uuid: "k1",
  name: "План доклада",
  created_at: "2026-03-01T10:00:00Z",
  updated_at: "2026-03-01T11:00:00Z",
  project_uuid: "p1",
  chat_messages: [
    {
      uuid: "m1",
      sender: "human",
      text: "старый текст",
      content: [{ type: "text", text: "Сделай план" }],
      created_at: "2026-03-01T10:00:00Z",
      attachments: [{ file_name: "notes.txt", file_type: "text/plain", extracted_content: "тезисы" }],
      files: [{ file_name: "slide.png" }],
    },
    {
      uuid: "m2",
      sender: "assistant",
      content: [
        { type: "thinking", thinking: "Нужно три части" },
        { type: "tool_use", name: "web_search", input: {} },
        { type: "text", text: "1. Введение" },
      ],
      created_at: "2026-03-01T10:01:00Z",
    },
  ],
}

describe("выгрузка Claude.ai (#973)", () => {
  test("сообщения, рассуждение, текст вложения; картинки нет в архиве", () => {
    const parsed = ChatImportClaude.parse([conversation])
    expect(parsed.missing).toEqual({ pictures: 1, files: 0 })
    expect(parsed.chats).toEqual([
      {
        key: "k1",
        title: "План доклада",
        created: Date.parse("2026-03-01T10:00:00Z"),
        updated: Date.parse("2026-03-01T11:00:00Z"),
        project: "p1",
        messages: [
          {
            role: "user",
            text: "Сделай план",
            time: Date.parse("2026-03-01T10:00:00Z"),
            files: [{ name: "notes.txt", text: "тезисы", mime: "text/plain" }],
          },
          {
            role: "assistant",
            text: "1. Введение",
            thinking: "Нужно три части",
            time: Date.parse("2026-03-01T10:01:00Z"),
          },
        ],
      },
    ])
  })

  test("проекты с инструкциями и документами; память", () => {
    const parsed = ChatImportClaude.parse(
      [],
      [
        {
          uuid: "p1",
          name: "Доклады",
          description: "Про конференции",
          prompt_template: "Пиши по-русски",
          docs: [
            { filename: "a.md", content: "текст" },
            { filename: "empty.md", content: "" },
          ],
        },
      ],
      [{ conversations_memory: "- Живёт в Казани\n- Любит краткость", project_memories: {} }],
    )
    expect(parsed.projects).toEqual([
      {
        key: "p1",
        name: "Доклады",
        instructions: "Про конференции\n\nПиши по-русски",
        docs: [{ name: "a.md", text: "текст" }],
      },
    ])
    expect(parsed.memory).toEqual(["Живёт в Казани", "Любит краткость"])
  })

  test("старая выгрузка — только text; узнаётся по chat_messages", () => {
    const parsed = ChatImportClaude.parse([{ uuid: "k2", chat_messages: [{ sender: "human", text: "привет" }] }])
    expect(parsed.chats[0]?.messages).toEqual([{ role: "user", text: "привет" }])
    expect(ChatImportClaude.looksLike([conversation])).toBe(true)
    expect(ChatImportClaude.looksLike([{ mapping: {} }])).toBe(false)
  })
})

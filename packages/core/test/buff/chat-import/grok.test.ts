import { describe, expect, test } from "bun:test"
import { ChatImportGrok } from "../../../src/buff/chat-import/index"

const at = (ms: number) => ({ $date: { $numberLong: String(ms) } })

describe("выгрузка Grok (#973)", () => {
  const names = [
    "ttl/30d/export_data/u1/prod-grok-backend.json",
    "ttl/30d/export_data/u1/prod-mc-asset-server/f1/content",
  ]
  const backend = {
    conversations: [
      {
        conversation: {
          id: "g1",
          title: "Рецепт",
          create_time: "2026-04-01T08:00:00Z",
          modify_time: "2026-04-01T08:10:00Z",
        },
        responses: [
          {
            response: {
              _id: "r1",
              sender: "human",
              message: "Борщ?",
              create_time: at(1_770_000_001_000),
              file_attachments: ["f1"],
            },
          },
          {
            response: {
              _id: "r2",
              parent_response_id: "r1",
              sender: "ASSISTANT",
              message: "старый",
              create_time: at(1_770_000_002_000),
            },
          },
          {
            response: {
              _id: "r3",
              parent_response_id: "r1",
              sender: "assistant",
              message: "Свёкла",
              model: "grok-4",
              thinking_trace: "вспоминаю",
              generated_image_urls: ["https://x/1.png"],
              create_time: at(1_770_000_003_000),
            },
          },
        ],
      },
    ],
  }

  test("ветвь к самому позднему ответу, файл из архива, нарисованное — недостающее", () => {
    expect(ChatImportGrok.backendFile(names)).toBe(names[0])
    const parsed = ChatImportGrok.parse(backend, names)
    expect(parsed.missing).toEqual({ pictures: 1, files: 0 })
    expect(parsed.chats).toEqual([
      {
        key: "g1",
        title: "Рецепт",
        created: Date.parse("2026-04-01T08:00:00Z"),
        updated: Date.parse("2026-04-01T08:10:00Z"),
        messages: [
          { role: "user", text: "Борщ?", time: 1_770_000_001_000, files: [{ name: "f1", entry: names[1]! }] },
          { role: "assistant", text: "Свёкла", thinking: "вспоминаю", time: 1_770_000_003_000, model: "grok-4" },
        ],
      },
    ])
  })

  test("тип файла по первым байтам", () => {
    expect(ChatImportGrok.sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toEqual({ mime: "image/png", ext: "png" })
    expect(ChatImportGrok.sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ mime: "image/jpeg", ext: "jpg" })
    expect(ChatImportGrok.sniff(new Uint8Array([1, 2]))).toEqual({ mime: "application/octet-stream", ext: "bin" })
  })
})

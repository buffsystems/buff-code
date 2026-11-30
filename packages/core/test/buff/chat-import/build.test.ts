import { describe, expect, test } from "bun:test"
import { ChatImportBuild } from "../../../src/buff/chat-import/index"

const chat = {
  key: "c1",
  title: "Отпуск",
  created: 1_700_000_000_000,
  updated: 1_700_000_100_000,
  messages: [
    { role: "user" as const, text: "Куда?", time: 1_700_000_000_000 },
    { role: "assistant" as const, text: "В Сочи", thinking: "море", model: "gpt-5" },
  ],
}

describe("чат источника — чатом движка (#973)", () => {
  test("сообщения, рассуждение, модель источника, метка импорта, исходные даты", () => {
    const data = ChatImportBuild.sessionOf({
      chat,
      source: "chatgpt",
      importID: "imp1",
      directory: "/home/u",
      untitled: "Без названия",
      files: new Map([[0, [{ name: "a.png", mime: "image/png", path: "/data/a.png", data: new Uint8Array([1, 2]) }]]]),
    })
    expect(data.info.id.startsWith("ses_")).toBe(true)
    expect(data.info.title).toBe("Отпуск")
    expect(String(data.info.location.directory)).toBe("/home/u")
    expect(ChatImportBuild.markOf(data.info.metadata)).toEqual({ source: "chatgpt", import: "imp1", key: "c1" })
    const [user, assistant] = data.messages
    expect(user?.type).toBe("user")
    if (user?.type !== "user") throw new Error()
    expect(user.text).toBe("Куда?")
    expect(user.files?.[0]).toMatchObject({
      name: "a.png",
      mime: "image/png",
      data: "AQI=",
      source: { type: "uri", uri: "file:///data/a.png" },
    })
    expect(assistant?.type).toBe("assistant")
    if (assistant?.type !== "assistant") throw new Error()
    expect(assistant.model).toEqual({ providerID: "chatgpt", id: "gpt-5" } as never)
    expect(assistant.content.map((c) => c.type)).toEqual(["reasoning", "text"])
    expect(user.id < assistant.id).toBe(true)
    expect(assistant.time.completed).toBeDefined()
  })

  test("чат постарше — id больше: список новых-сверху идёт в порядке источника", () => {
    const at = (created: number) =>
      ChatImportBuild.sessionOf({
        chat: { ...chat, created },
        source: "claude",
        importID: "i",
        directory: "/h",
        untitled: "x",
      }).info.id
    expect(at(1_600_000_000_000) > at(1_700_000_000_000)).toBe(true)
  })

  test("без названия — название по умолчанию", () => {
    const data = ChatImportBuild.sessionOf({
      chat: { ...chat, title: " " },
      source: "grok",
      importID: "i",
      directory: "/h",
      untitled: "Чат из Grok",
    })
    expect(data.info.title).toBe("Чат из Grok")
  })
})

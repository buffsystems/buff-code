import { describe, expect, test } from "bun:test"
import type { SessionMessageUser } from "@opencode/client/promise"
import { extractPromptComments, extractPromptFromMessage } from "./prompt"
import { buildPromptRequest } from "./request"

describe("extractPromptFromMessage", () => {
  test("restores multiple uploaded attachments", () => {
    const message = {
      id: "msg_1",
      type: "user",
      text: "check these",
      files: [
        { data: "AAA", mime: "image/png", source: { type: "inline" }, name: "a.png" },
        { data: "BBB", mime: "application/pdf", source: { type: "inline" }, name: "b.pdf" },
      ],
      time: { created: 1 },
    } satisfies SessionMessageUser

    const result = extractPromptFromMessage(message)

    expect(result).toHaveLength(3)
    expect(result[0]).toMatchObject({ type: "text", content: "check these" })
    expect(result.slice(1)).toMatchObject([
      {
        type: "image",
        filename: "a.png",
        mime: "image/png",
        blob: expect.objectContaining({ id: expect.any(String) }),
      },
      {
        type: "image",
        filename: "b.pdf",
        mime: "application/pdf",
        blob: expect.objectContaining({ id: expect.any(String) }),
      },
    ])
  })

  test("restores optimistic data URLs and review comments", () => {
    const message = {
      id: "msg_1",
      type: "user",
      text: "model text",
      metadata: {
        displayText: "visible text",
        comments: [
          {
            path: "src/app.ts",
            comment: "check this",
            selection: { startLine: 2, startChar: 0, endLine: 2, endChar: 4 },
            origin: "review",
          },
        ],
      },
      files: [
        {
          data: "",
          mime: "image/png",
          source: { type: "uri", uri: "data:image/png;base64,AAA" },
          name: "a.png",
        },
      ],
      time: { created: 1 },
    } satisfies SessionMessageUser

    expect(extractPromptFromMessage(message)).toMatchObject([
      { type: "text", content: "visible text" },
      { type: "image", filename: "a.png", mime: "image/png" },
    ])
    expect(extractPromptComments(message)).toMatchObject([
      { path: "src/app.ts", comment: "check this", origin: "review" },
    ])
  })

  // #1260: an attachment stands in the text as a mark (#1146). Taken for a project file's mention, it
  // came back as «file:///repo/[Картинка 1]» — not attached, and the send was refused.
  test("restores marked attachments on their marks, not as project files", () => {
    const base64 = (value: string) => Buffer.from(value).toString("base64")
    const text = "На [Картинка 1], в [Файл 2: a.pdf], [Текст 3: 3 строки] и [Цитата 4: 2 строки]"
    const mention = (label: string) => ({
      text: label,
      start: text.indexOf(label),
      end: text.indexOf(label) + label.length,
    })
    const message = {
      id: "msg_1",
      type: "user",
      text,
      files: [
        { data: "AAAA", mime: "image/png", source: { type: "inline" }, name: "a.png", mention: mention("[Картинка 1]") },
        { data: "BBBB", mime: "application/pdf", source: { type: "inline" }, name: "a.pdf", mention: mention("[Файл 2: a.pdf]") },
        {
          data: base64("раз\nдва\nтри"),
          mime: "text/plain",
          source: { type: "inline" },
          name: "text-3.txt",
          mention: mention("[Текст 3: 3 строки]"),
        },
        {
          data: base64("> так\n> сказано"),
          mime: "text/plain",
          source: { type: "inline" },
          name: "quote-4.txt",
          mention: mention("[Цитата 4: 2 строки]"),
        },
      ],
      time: { created: 1 },
    } satisfies SessionMessageUser

    const restored = extractPromptFromMessage(message, { directory: "/repo" })
    expect(restored).toMatchObject([
      { type: "text", content: text },
      { type: "image", filename: "a.png", mime: "image/png", mark: 1, blob: { url: "data:image/png;base64,AAAA" } },
      { type: "image", filename: "a.pdf", mime: "application/pdf", mark: 2 },
      { type: "buff-text", kind: "paste", text: "раз\nдва\nтри", mark: 3 },
      { type: "buff-text", kind: "quote", text: "так\nсказано", mark: 4 },
    ])

    // Sent again, the message carries the same files at the same places.
    const again = buildPromptRequest({
      prompt: restored,
      context: [],
      images: restored.flatMap((part) => (part.type === "image" ? [{ ...part, dataUrl: part.blob.url }] : [])),
      text,
      sessionDirectory: "/repo",
    })
    expect(again.text).toBe(text)
    expect(again.files.map((file) => ({ uri: file.uri, name: file.name, mention: file.mention }))).toEqual(
      message.files.map((file) => ({ uri: `data:${file.mime};base64,${file.data}`, name: file.name, mention: file.mention })),
    )
  })

  test("restores files sent by their path", () => {
    const attachments: Record<string, string>[] = [
      { name: "big.zip", mime: "application/zip", path: "/tmp/big.zip", mark: "[Файл 1: big.zip]" },
      { name: "old.zip", mime: "application/zip", path: "/tmp/old.zip" },
    ]
    const message = {
      id: "msg_1",
      type: "user",
      text: "Разбери [Файл 1: big.zip]\n[Файл 1: big.zip] Attached file: `/tmp/big.zip`",
      metadata: {
        displayText: "Разбери [Файл 1: big.zip]",
        comments: [],
        attachments,
      },
      time: { created: 1 },
    } satisfies SessionMessageUser

    const restored = extractPromptFromMessage(message)
    expect(restored).toMatchObject([
      { type: "text", content: "Разбери [Файл 1: big.zip]" },
      { type: "path", filename: "big.zip", path: "/tmp/big.zip", mark: 1 },
      { type: "path", filename: "old.zip", path: "/tmp/old.zip" },
    ])
    expect(restored[2]).not.toHaveProperty("mark")
  })

  test("a commented file comes back with its comment, not as an attachment too", () => {
    const message = {
      id: "msg_1",
      type: "user",
      text: "model text",
      metadata: { displayText: "visible text", comments: [{ path: "src/app.ts", comment: "check this" }] },
      files: [{ data: "AAAA", mime: "text/plain", source: { type: "uri", uri: "file:///repo/src/app.ts" }, name: "app.ts" }],
      time: { created: 1 },
    } satisfies SessionMessageUser

    expect(extractPromptFromMessage(message)).toMatchObject([{ type: "text", content: "visible text" }])
    expect(extractPromptFromMessage(message)).toHaveLength(1)
  })

  test("keeps the directory of a file mention without an at-sign", () => {
    const message = {
      id: "msg_1",
      type: "user",
      text: "inspect src/client.ts",
      files: [
        {
          data: "",
          mime: "text/plain",
          source: { type: "uri", uri: "file:///repo/src/client.ts" },
          name: "client.ts",
          mention: { text: "src/client.ts", start: 8, end: 21 },
        },
      ],
      time: { created: 1 },
    } satisfies SessionMessageUser

    expect(extractPromptFromMessage(message)).toMatchObject([
      { type: "text", content: "inspect " },
      { type: "file", content: "src/client.ts", path: "src/client.ts" },
    ])
  })

  test("uses model text when presentation metadata is incomplete", () => {
    const message = {
      id: "msg_1",
      type: "user",
      text: "model text",
      metadata: { displayText: "partial display text" },
      time: { created: 1 },
    } satisfies SessionMessageUser

    expect(extractPromptFromMessage(message)[0]).toMatchObject({ type: "text", content: "model text" })
  })

  test("restores skill mentions as structured Composer parts", () => {
    const message = {
      id: "msg_1",
      type: "user",
      text: "Use @review",
      skills: [{ id: "review", name: "Review", mention: { text: "@review", start: 4, end: 11 } }],
      time: { created: 1 },
    } satisfies SessionMessageUser

    expect(extractPromptFromMessage(message)).toMatchObject([
      { type: "text", content: "Use " },
      {
        type: "skill",
        id: "review",
        name: "Review",
        content: "@review",
      },
    ])
  })
})

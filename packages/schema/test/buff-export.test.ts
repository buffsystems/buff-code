// Выгрузка чата (#969): человек забирает переписку файлом — markdown для чтения, JSON для программ.
import { describe, expect, test } from "bun:test"
import { BuffI18n } from "../src/buff-i18n.js"
import { BuffExport } from "../src/buff-export.js"

const ru: BuffI18n.T = (s, p) => BuffI18n.t("ru", s, p)

const chat = {
  info: { title: "Меню: осень/зима?", time: { created: Date.UTC(2026, 10, 24, 9, 0, 0) } },
  messages: [
    {
      type: "user",
      text: "Собери меню",
      files: [{ name: "prices.csv", mime: "text/csv", data: "QQ==" }],
      time: { created: 1 },
    },
    {
      type: "assistant",
      model: { id: "kimi-k2", providerID: "own" },
      cost: 0.12,
      content: [
        { type: "reasoning", text: "подумаю про цены" },
        { type: "tool", name: "read", state: { status: "completed", input: { filePath: "a.txt" } } },
        { type: "text", text: "Готово." },
        {
          type: "tool",
          name: "send_file",
          state: {
            status: "completed",
            metadata: { sent: { file: "menu.md", name: "menu.md", mime: "text/markdown", bytes: 9 } },
          },
        },
        { type: "text", text: "Файл рядом." },
      ],
      time: { created: 2, completed: 3 },
    },
    { type: "idle", outcome: "succeeded", time: { created: 3 } },
    {
      type: "assistant",
      content: [],
      error: { type: "provider.transport", message: "litellm: own/kimi is down" },
      time: { created: 4 },
    },
  ],
}

describe("the file's name", () => {
  test("the chat's title without the signs a file system refuses; an untitled chat is «chat»", () => {
    expect(BuffExport.fileName("Меню: осень/зима?", "md")).toBe("Меню осень зима.md")
    expect(BuffExport.fileName("  ", "json")).toBe("chat.json")
  })
})

describe("markdown", () => {
  test("the title, then who said what — in the person's language; attached and sent files by name", () => {
    expect(BuffExport.markdown(chat, ru)).toBe(
      [
        "# Меню: осень/зима?",
        "",
        "## Вы",
        "",
        "Собери меню",
        "",
        "Файл: prices.csv",
        "",
        "## Buff Code",
        "",
        "Готово.",
        "",
        "Файл: menu.md",
        "",
        "Файл рядом.",
        "",
      ].join("\n"),
    )
    expect(BuffExport.markdown({ info: {}, messages: [] }, BuffI18n.english)).toBe("# Chat\n")
  })

  test("neither form names a model, a provider, a cost, the reasoning or an error's raw words", () => {
    for (const text of [BuffExport.markdown(chat, ru), JSON.stringify(BuffExport.json(chat))])
      expect(text).not.toMatch(/kimi|own|litellm|0\.12|подумаю|provider/)
  })
})

describe("json", () => {
  test("the same reading as data: role, time, text and the files' names", () => {
    expect(BuffExport.json(chat)).toEqual({
      title: "Меню: осень/зима?",
      created: Date.UTC(2026, 10, 24, 9, 0, 0),
      messages: [
        { role: "user", time: 1, text: "Собери меню", files: ["prices.csv"] },
        { role: "assistant", time: 2, text: "Готово.\n\nФайл рядом.", files: ["menu.md"] },
      ],
    })
  })
})

describe("pieces (#1122)", () => {
  const picture = { name: "photo.png", mime: "image/png", data: "iVBO" }
  const work = {
    info: { title: "Работа" },
    messages: [
      {
        type: "user",
        text: "Покажи",
        files: [picture, { name: "note", mime: "text/plain", data: "QQ==", mention: { type: "file" } }],
        time: { created: 1 },
      },
      { type: "shell", command: "ls", output: { output: "a.txt\n" }, time: { created: 2 } },
      {
        type: "assistant",
        content: [
          { type: "reasoning", text: "посмотрю файл" },
          {
            type: "tool",
            name: "read",
            state: { status: "completed", input: { filePath: "a.txt" }, content: [{ type: "text", text: "```x```" }] },
          },
          {
            type: "tool",
            name: "bash",
            state: { status: "error", input: { command: "false" }, error: { message: "exit 1" } },
          },
          { type: "tool", name: "edit", state: { status: "streaming", input: "{" } },
          {
            type: "tool",
            name: "send_file",
            state: {
              status: "completed",
              metadata: { sent: { file: "/home/me/pictures/cat.jpg", name: "cat.jpg", mime: "image/jpeg", bytes: 3 } },
            },
          },
          { type: "text", text: "Вот." },
        ],
        time: { created: 3 },
      },
    ],
  }

  test("by default only the conversation: pictures carry their bytes or the machine's path, mentions stay out", () => {
    expect(BuffExport.pieces(work)).toEqual([
      { kind: "who", role: "user" },
      { kind: "text", text: "Покажи" },
      { kind: "file", name: "photo.png", picture: { mime: "image/png", data: "iVBO" } },
      { kind: "who", role: "assistant" },
      { kind: "file", name: "cat.jpg", picture: { mime: "image/jpeg", path: "/home/me/pictures/cat.jpg" } },
      { kind: "text", text: "Вот." },
    ])
  })

  // #1128: a tool loaded on demand runs inside another call (`execute`); the file it hands over is
  // recorded on the nested call — the chat shows its card, the export left the picture out.
  test("a file handed over by a nested call is in the export, with or without the work", () => {
    const nested = {
      messages: [
        {
          type: "assistant",
          content: [
            {
              type: "tool",
              name: "execute",
              state: {
                status: "completed",
                input: { code: "draw()" },
                metadata: {
                  toolCalls: [
                    { tool: "read", status: "completed" },
                    {
                      tool: "draw.draw_image",
                      status: "completed",
                      sent: { file: "/home/me/chat/circle.png", name: "circle.png", mime: "image/png", bytes: 4 },
                    },
                  ],
                },
              },
            },
          ],
        },
      ],
    } as BuffExport.Transfer
    const file: BuffExport.Piece = {
      kind: "file",
      name: "circle.png",
      picture: { mime: "image/png", path: "/home/me/chat/circle.png" },
    }
    expect(BuffExport.pieces(nested, {}).filter((piece) => piece.kind === "file")).toEqual([file])
    const work = BuffExport.pieces(nested, { work: true })
    expect(work.filter((piece) => piece.kind === "file")).toEqual([file])
    expect(work.some((piece) => piece.kind === "tool" && piece.name === "execute")).toBe(true)
  })

  test("with the agent's work: thinking, finished tool calls with input, output and error, the person's commands", () => {
    const shown = BuffExport.pieces(work, { work: true })
    expect(shown.filter((piece) => piece.kind !== "who" && piece.kind !== "text" && piece.kind !== "file")).toEqual([
      { kind: "command", command: "ls", output: "a.txt\n" },
      { kind: "thinking", text: "посмотрю файл" },
      { kind: "tool", name: "read", input: '{\n  "filePath": "a.txt"\n}', output: ["```x```"] },
      { kind: "tool", name: "bash", input: '{\n  "command": "false"\n}', output: [], error: "exit 1" },
    ])
  })

  test("markdown with the work: thinking quoted, code in a fence its own backticks cannot close", () => {
    const text = BuffExport.markdown(work, ru, { work: true })
    expect(text).toContain("> **Рассуждения**\n>\n> посмотрю файл")
    expect(text).toContain("**Инструмент: read**")
    expect(text).toContain("````\n```x```\n````")
    expect(text).toContain("Ошибка: exit 1")
    expect(text).toContain("**Команда**\n\n```sh\n$ ls\na.txt\n```")
    expect(BuffExport.markdown(work, ru)).not.toMatch(/Рассуждения|Инструмент|Команда/)
  })

  test("the JSON form keeps its reading: words and file names only", () => {
    expect(BuffExport.json(work).messages).toEqual([
      { role: "user", time: 1, text: "Покажи", files: ["photo.png"] },
      { role: "assistant", time: 3, text: "Вот.", files: ["cat.jpg"] },
    ])
  })
})

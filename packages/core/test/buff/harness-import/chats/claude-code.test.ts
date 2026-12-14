import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { HarnessChatsClaudeCode } from "../../../../src/buff/harness-import/chats/index"
import { HarnessImport } from "../../../../src/buff/harness-import/index"
import { fixture, golden, view } from "./golden"
import { history } from "./history"

const options = { home: "/home/dev", untitled: "Chat from Claude Code" }

describe("чат Claude Code — чатом Buff Code (#1138)", () => {
  test("эталон: ветка, параллельные вызовы, картинки, рассуждение, сжатие, служебное", async () => {
    const chat = await HarnessChatsClaudeCode.convert(fixture("claude-session.jsonl"), options)
    const actual = view(chat)
    expect(actual).toEqual(golden("claude-session", actual) as typeof actual)
  })

  test("главное по шагам — без эталона", async () => {
    const chat = await HarnessChatsClaudeCode.convert(fixture("claude-session.jsonl"), options)
    const { messages } = chat.data
    expect(chat.key).toBe("claude:claude-session")
    expect(chat.title).toBe("Discount field on the cart page")
    expect(String(chat.data.info.location.directory)).toBe("/home/dev/projects/shop")
    expect(messages.map((m) => m.type)).toEqual([
      "user",
      "assistant",
      "assistant",
      "assistant",
      "idle",
      "user",
      "assistant",
      "idle",
      "user",
      "synthetic",
      "compaction",
      "assistant",
      "idle",
    ])
    // Каждый ход закрыт отметкой, как в чате Buff Code: по ней окно и консоль делят ходы, считают
    // их время и правки. Отметка — не сообщение: в счёт сообщений не входит; время — конец хода.
    expect(chat.stats.messages).toBe(messages.filter((m) => m.type !== "idle").length)
    messages.forEach((m, i) => {
      if (m.type !== "idle") return
      expect(m.outcome).toBe("succeeded")
      const before = messages[i - 1]!
      const end = before.type === "assistant" ? (before.time.completed ?? before.time.created) : before.time.created
      expect(DateTime.toEpochMillis(m.time.created)).toBeGreaterThan(DateTime.toEpochMillis(end))
    })
    // Ответ модели одним сообщением: пустое рассуждение пропущено, параллельные вызовы оба здесь.
    const first = messages[1]!
    if (first.type !== "assistant") throw new Error("assistant expected")
    expect(first.content.map((c) => (c.type === "tool" ? `${c.name}:${c.state.status}` : c.type))).toEqual([
      "reasoning",
      "text",
      "shell:completed",
      "read:completed",
    ])
    const read = first.content[3]!
    if (read.type !== "tool" || read.state.status !== "completed") throw new Error("read expected")
    expect(read.state.input).toEqual({ path: "/home/dev/projects/shop/src/cart/total.ts" })
    expect(read.state.content.map((c) => c.type)).toEqual(["text", "file"])
    expect(read.state.metadata).toEqual({ importedTool: "Read" })
    // Ошибка инструмента — шаг с ошибкой и текстом.
    const edit = messages[2]!
    if (edit.type !== "assistant" || edit.content[0]?.type !== "tool") throw new Error("edit expected")
    expect(edit.content[0].state.status).toBe("error")
    // Отброшенная ветка («Never mind…») не пришла; картинка человека — вложением.
    const user = messages[5]!
    if (user.type !== "user") throw new Error("user expected")
    expect(user.text).toBe("Here is a screenshot of the bug")
    expect(user.files?.map((f) => f.mime)).toEqual(["image/png"])
    expect(messages.some((m) => m.type === "user" && m.text.includes("Never mind"))).toBe(false)
    // Сжатие: резюме и причина из записи границы.
    const compaction = messages[10]!
    if (compaction.type !== "compaction" || compaction.status !== "completed") throw new Error("compaction expected")
    expect(compaction.reason).toBe("manual")
    expect(compaction.summary).toContain("discount field")
    expect(chat.stats).toMatchObject({
      errors: 1,
      truncated: true,
      orphans: 1,
      unanswered: 1,
      version: "2.1.341",
      skipped: { branch: 2, sidechain: 1, "future-record": 1, "future-message": 1, "assistant/api-error": 1 },
    })
  })

  test("старая версия: название из summary, подагент Task, сжатие без logicalParentUuid", async () => {
    const chat = await HarnessChatsClaudeCode.convert(fixture("claude-old.jsonl"), options)
    const actual = view(chat)
    expect(actual).toEqual(golden("claude-old", actual) as typeof actual)
    expect(chat.title).toBe("Fix the login redirect")
    const types = chat.data.messages.map((m) => m.type)
    expect(types).toEqual(["user", "assistant", "assistant", "compaction", "idle", "user", "assistant", "idle"])
    const task = chat.data.messages[1]!
    if (task.type !== "assistant" || task.content[1]?.type !== "tool") throw new Error("task expected")
    expect(task.content[1].name).toBe("subagent")
    expect(task.content[1].state.input).toEqual({
      agent: "general-purpose",
      description: "Find router",
      prompt: "Where is the login route?",
    })
  })

  test("продолжение: история для модели — вызовы с результатами, без сирот", async () => {
    for (const name of ["claude-session.jsonl", "claude-old.jsonl"]) {
      const chat = await HarnessChatsClaudeCode.convert(fixture(name), options)
      const { messages, problems } = history(chat.data)
      expect(problems).toEqual([])
      expect(messages.length).toBeGreaterThan(0)
      // Движок читает историю с последнего сжатия: она начинается резюме от имени человека.
      const from = chat.data.messages.findLastIndex((m) => m.type === "compaction")
      const tail = history({ ...chat.data, messages: chat.data.messages.slice(from) })
      expect(tail.problems).toEqual([])
      expect(tail.messages[0]?.role).toBe("user")
    }
  })

  test("взгляд по краям файла: название, первые слова, даты, каталог", async () => {
    const peek = await HarnessChatsClaudeCode.peek(fixture("claude-session.jsonl"))
    expect(peek).toMatchObject({
      source: "claude",
      key: "claude:claude-session",
      title: "Discount field on the cart page",
      prompt: "Add a discount field to the cart page",
      cwd: "/home/dev/projects/shop",
      created: Date.parse("2026-11-02T10:00:00.000Z"),
      updated: Date.parse("2026-11-02T10:15:00.000Z"),
    })
    expect(HarnessChatsClaudeCode.isSubagent("/x/.claude/projects/p/abc/subagents/agent-1.jsonl")).toBe(true)
    expect(HarnessChatsClaudeCode.isSubagent("/x/.claude/projects/p/abc.jsonl")).toBe(false)
    expect(peek.silent).toBeUndefined()
  })

  // Приёмка владельца (#1138): 45 строк «чат без названия — файл чата пуст». Claude Code заводит файл,
  // открыв чат, где ничего не написали: в нём только служебные строки. Такой чат не предлагается.
  test("файл без сообщений — не чат: в списке его нет; с сообщением — есть", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "claude-silent-"))
    try {
      const dir = path.join(home, "projects", "-work-shop")
      await mkdir(dir, { recursive: true })
      const snapshot = JSON.stringify({ type: "file-history-snapshot", messageId: "m1", snapshot: {} })
      const meta = JSON.stringify({
        type: "user",
        isMeta: true,
        cwd: "/work/shop",
        message: { role: "user", content: "<caveat/>" },
      })
      await writeFile(path.join(dir, "silent.jsonl"), `${snapshot}\n${meta}\n`)
      const said = JSON.stringify({
        type: "user",
        cwd: "/work/shop",
        timestamp: "2026-11-02T10:00:00.000Z",
        message: { role: "user", content: "Add a discount field" },
      })
      await writeFile(path.join(dir, "said.jsonl"), `${snapshot}\n${said}\n`)
      expect((await HarnessChatsClaudeCode.peek(path.join(dir, "silent.jsonl"))).silent).toBe(true)
      expect((await HarnessImport.claudeChats(home)).map((chat) => chat.id)).toEqual(["said"])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

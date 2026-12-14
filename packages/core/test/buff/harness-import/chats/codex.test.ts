import { describe, expect, test } from "bun:test"
import { HarnessChatsCodex } from "../../../../src/buff/harness-import/chats/index"
import { fixture, golden, view } from "./golden"
import { history } from "./history"

const options = { home: "/home/dev", untitled: "Chat from Codex" }

const kinds = (chat: Awaited<ReturnType<typeof HarnessChatsCodex.convert>>) =>
  chat.data.messages.map((m) =>
    m.type === "assistant"
      ? `assistant[${m.content.map((c) => (c.type === "tool" ? `${c.name}:${c.state.status}` : c.type)).join(",")}]`
      : m.type,
  )

describe("чат Codex — чатом Buff Code (#1138)", () => {
  test("новая версия (0.160): скрипт exec, apply_patch, картинка, сжатие; event_msg не задваивает", async () => {
    const chat = await HarnessChatsCodex.convert(fixture("codex-new.jsonl"), options)
    const actual = view(chat)
    expect(actual).toEqual(golden("codex-new", actual) as typeof actual)
    expect(chat.key).toBe("codex:01a10000-1111-7222-8333-944444444444")
    expect(chat.title).toBe("Why does the health check fail?")
    expect(kinds(chat)).toEqual([
      "user",
      "assistant[text,reasoning,shell:completed]",
      "assistant[execute:completed]",
      "assistant[patch:completed]",
      "assistant[text]",
      "compaction",
      "idle",
      "user",
      "assistant[mcp__deploy__restart:error]",
      "idle",
    ])
    const user = chat.data.messages[0]!
    if (user.type !== "user") throw new Error("user expected")
    expect(user.files?.map((f) => f.mime)).toEqual(["image/png"])
    const patch = chat.data.messages[3]!
    if (
      patch.type !== "assistant" ||
      patch.content[0]?.type !== "tool" ||
      patch.content[0].state.status !== "completed"
    )
      throw new Error("patch expected")
    expect(patch.content[0].state.metadata?.files).toEqual([
      {
        file: "etc/api.conf",
        patch: "--- a/etc/api.conf\n+++ b/etc/api.conf\n@@ -1,1 +1,1 @@\n-port=99999\n+port=8080\n",
        additions: 1,
        deletions: 1,
        status: "modified",
      },
      {
        file: "docs/port.md",
        patch: "--- /dev/null\n+++ b/docs/port.md\n@@ -0,0 +1,1 @@\n+The API listens on 8080.\n",
        additions: 1,
        deletions: 0,
        status: "added",
      },
    ])
    expect(chat.stats).toMatchObject({ truncated: true, unanswered: 1, version: "0.160.0" })
    expect(chat.stats.skipped["event_msg/item_completed"]).toBe(2)
  })

  test("ранняя версия без обёртки: shell argv, local_shell, web_search, JSON-вывод", async () => {
    const chat = await HarnessChatsCodex.convert(fixture("codex-old.jsonl"), options)
    const actual = view(chat)
    expect(actual).toEqual(golden("codex-old", actual) as typeof actual)
    expect(chat.key).toBe("codex:0f0e0d0c-0b0a-4909-8807-060504030201")
    expect(kinds(chat)).toEqual([
      "user",
      // Что пришло после результатов инструмента — следующий запрос к модели, новое сообщение.
      "assistant[reasoning,shell:completed]",
      "assistant[shell:completed]",
      "assistant[websearch:completed,text]",
      "idle",
    ])
    const [, first, second] = chat.data.messages
    if (first?.type !== "assistant" || first.content[1]?.type !== "tool") throw new Error("shell expected")
    if (second?.type !== "assistant" || second.content[0]?.type !== "tool") throw new Error("local shell expected")
    expect(first.content[1].state.input).toEqual({ command: "ls -la", workdir: "/work/tool", timeout: 10000 })
    expect(second.content[0].state.input).toEqual({ command: "git log -1 --format=%s" })
    const out = first.content[1].state
    if (out.status !== "completed") throw new Error("completed expected")
    expect(out.content).toEqual([{ type: "text", text: "README.md\nsrc\n" }])
  })

  test("средняя версия: название из session_index, рассуждение текстом, apply_patch аргументом", async () => {
    const names = await HarnessChatsCodex.titles(fixture("codex-index.jsonl"))
    expect(names.get("5a5a5a5a-6b6b-4c7c-8d8d-9e9e9e9e9e9e")).toBe("Version bump")
    const chat = await HarnessChatsCodex.convert(fixture("codex-mid.jsonl"), {
      ...options,
      title: names.get("5a5a5a5a-6b6b-4c7c-8d8d-9e9e9e9e9e9e"),
    })
    const actual = view(chat)
    expect(actual).toEqual(golden("codex-mid", actual) as typeof actual)
    expect(chat.title).toBe("Version bump")
    expect(kinds(chat)).toEqual(["user", "assistant[reasoning,patch:completed]", "assistant[text]", "idle"])
    expect(chat.stats.skipped).toMatchObject({
      "event_msg/user_message": 1,
      "event_msg/agent_message": 1,
      future_kind: 1,
    })
    expect(await HarnessChatsCodex.titles(fixture("missing.jsonl"))).toEqual(new Map())
  })

  test("продолжение: история для модели — вызовы с результатами, без сирот", async () => {
    for (const name of ["codex-new.jsonl", "codex-old.jsonl", "codex-mid.jsonl"]) {
      const chat = await HarnessChatsCodex.convert(fixture(name), options)
      expect(history(chat.data).problems).toEqual([])
    }
  })

  test("взгляд по краям файла", async () => {
    const names = await HarnessChatsCodex.titles(fixture("codex-index.jsonl"))
    expect(await HarnessChatsCodex.peek(fixture("codex-mid.jsonl"), names)).toMatchObject({
      source: "codex",
      key: "codex:5a5a5a5a-6b6b-4c7c-8d8d-9e9e9e9e9e9e",
      title: "Version bump",
      prompt: "Bump the version to 2.0",
      cwd: "/work/site",
      created: Date.parse("2025-09-14T16:00:00.000Z"),
      updated: Date.parse("2025-09-14T16:00:08.000Z"),
    })
    expect(await HarnessChatsCodex.peek(fixture("codex-old.jsonl"))).toMatchObject({
      key: "codex:0f0e0d0c-0b0a-4909-8807-060504030201",
      title: "List the files here",
    })
  })
})

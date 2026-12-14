import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { ConfigAgent } from "@opencode/schema/config/agent"
import { ConfigCommand } from "@opencode/schema/config/command"
import { ConfigMarkdown } from "../../../src/config/markdown"
import { claudeAgent, claudeCommand, codexAgent, codexPrompt, customID } from "../../../src/buff/harness-import/customs"

const t = BuffI18n.english
const custom = (converted: ReturnType<typeof claudeCommand>) => {
  if (!converted.ok) throw new Error(converted.reason)
  return converted.custom
}
/** Файл агента — родной формат Buff Code: каждое поле шапки ядро знает, запись разбирается. */
const nativeAgent = (content: string) => {
  const parsed = ConfigMarkdown.parse(content)
  for (const key of Object.keys(parsed.data)) expect(Object.keys(ConfigAgent.Info.fields)).toContain(key)
  return Schema.decodeUnknownSync(ConfigAgent.Info)({ ...parsed.data, system: parsed.content.trim() })
}
const nativeCommand = (content: string) => {
  const parsed = ConfigMarkdown.parse(content)
  return Schema.decodeUnknownSync(ConfigCommand.Info)({ ...parsed.data, template: parsed.content.trim() })
}

test("имя записи — строчная латиница, цифры и дефис, папки — через косую черту", () => {
  expect(customID("Frontend/My_Component.md")).toBe("frontend/my-component")
  expect(customID("a\\b.md")).toBe("a/b")
  expect(customID("___.md")).toBe("")
})

describe("команды (#1138)", () => {
  test("Claude Code: описание остаётся, подстановки те же, лишние поля названы", () => {
    const got = custom(
      claudeCommand(
        "review-pr.md",
        "---\ndescription: Review a pull request\nargument-hint: [pr]\nallowed-tools: Bash(gh:*)\n---\nReview #$1.\n\n!`gh pr view $1`\n",
        t,
      ),
    )
    expect(got).toEqual({
      kind: "command",
      id: "review-pr",
      file: "commands/review-pr.md",
      content: "---\ndescription: Review a pull request\n---\n\nReview #$1.\n\n!`gh pr view $1`\n",
      notes: ["not carried over: argument-hint, allowed-tools"],
    })
    expect(nativeCommand(got.content).template).toBe("Review #$1.\n\n!`gh pr view $1`")
  })
  test("Claude Code: папка — пространство имён, остаётся папкой; псевдоним модели не переносится", () => {
    const got = custom(
      claudeCommand("frontend/component.md", "---\ndescription: Make it\nmodel: sonnet\n---\nCreate $ARGUMENTS.\n", t),
    )
    expect(got.id).toBe("frontend/component")
    expect(got.file).toBe("commands/frontend/component.md")
    expect(got.notes).toEqual(["not carried over: model"])
  })
  test("Claude Code: модель провайдер/модель переносится", () => {
    const got = custom(claudeCommand("x.md", "---\nmodel: anthropic/claude-x\n---\nGo.\n", t))
    expect(got.content).toBe("---\nmodel: anthropic/claude-x\n---\n\nGo.\n")
    expect(nativeCommand(got.content).model as unknown).toEqual({ providerID: "anthropic", model: "claude-x" })
  })
  test("без шапки — только текст", () => {
    expect(custom(claudeCommand("plain.md", "Explain $ARGUMENTS.\n", t)).content).toBe("Explain $ARGUMENTS.\n")
  })
  test("сломанная шапка YAML — причина со строкой", () => {
    expect(claudeCommand("standup.md", "---\ndescription: x\ntags: [a, b\n---\nbody\n", t)).toEqual({
      ok: false,
      reason: "broken YAML header, line 4",
    })
  })
  test("промпт Codex: $$ — доллар, именованные подстановки названы", () => {
    const got = custom(
      codexPrompt(
        "changelog.md",
        "---\ndescription: Changelog\nargument-hint: FILE=<p>\n---\nFor $1 from $ARGUMENTS; read $FILE. Cost: $$5.\n",
        t,
      ),
    )
    expect(got.content).toBe("---\ndescription: Changelog\n---\n\nFor $1 from $ARGUMENTS; read $FILE. Cost: $5.\n")
    expect(got.notes).toEqual(["not carried over: argument-hint", "named placeholders are not filled in: $FILE"])
  })
})

describe("агенты (#1138)", () => {
  const all = `---
name: code-reviewer
description: Reviews diffs before a merge
tools: Read, Grep, Glob, Bash(git:*), mcp__github__get_pr, TodoWrite
disallowedTools: Write
model: sonnet
permissionMode: plan
maxTurns: 12
skills: [review]
mcpServers: [github]
color: blue
memory: user
effort: high
---
You are a careful reviewer.
`
  test("Claude Code: все поля — что есть у Buff Code, переносится; остальное названо", () => {
    const got = custom(claudeAgent("code-reviewer.md", all, t))
    expect(got.id).toBe("code-reviewer")
    expect(got.file).toBe("agents/code-reviewer.md")
    expect(got.content).toBe(`---
description: Reviews diffs before a merge
mode: subagent
color: "#3b82f6"
steps: 12
memory: user
permissions:
  - action: "*"
    resource: "*"
    effect: deny
  - action: read
    resource: "*"
    effect: allow
  - action: grep
    resource: "*"
    effect: allow
  - action: glob
    resource: "*"
    effect: allow
  - action: shell
    resource: "*"
    effect: allow
  - action: edit
    resource: "*"
    effect: deny
---

You are a careful reviewer.
`)
    expect(got.notes).toEqual([
      "not carried over: model, permissionMode, skills, mcpServers, effort",
      "tools Buff Code does not have: mcp__github__get_pr, TodoWrite",
    ])
    const agent = nativeAgent(got.content)
    expect(agent.mode).toBe("subagent")
    expect(agent.memory).toBe("user")
    expect(agent.steps).toBe(12)
  })
  test("Claude Code: список инструментов YAML, модель провайдер/модель, свой цвет", () => {
    const got = custom(
      claudeAgent(
        "t.md",
        '---\nname: test-runner\ndescription: Runs tests\ntools:\n  - Bash\n  - Read\nmodel: anthropic/claude-haiku-4-5\ncolor: "#12ab34"\n---\nRun them.\n',
        t,
      ),
    )
    expect(got.notes).toEqual([])
    expect(nativeAgent(got.content)).toMatchObject({
      model: { providerID: "anthropic", model: "claude-haiku-4-5" },
      color: "#12ab34",
    })
  })
  test("Claude Code: без описания или без текста — причина", () => {
    expect(claudeAgent("n.md", "---\nname: n\n---\nText.\n", t)).toEqual({
      ok: false,
      reason: "the agent has no description",
    })
    expect(claudeAgent("n.md", "---\nname: n\ndescription: d\n---\n", t)).toEqual({
      ok: false,
      reason: "the agent has no instructions",
    })
  })
  test("Codex TOML: developer_instructions — инструкция, модель и усилие названы", () => {
    const got = custom(
      codexAgent(
        "docs-writer.toml",
        {
          name: "docs-writer",
          description: "Writes docs",
          model: "gpt-5-codex",
          model_reasoning_effort: "high",
          developer_instructions: "\nYou write docs.\n",
        },
        t,
      ),
    )
    expect(got.content).toBe("---\ndescription: Writes docs\nmode: subagent\n---\n\nYou write docs.\n")
    expect(got.notes).toEqual(["not carried over: model, model_reasoning_effort"])
    nativeAgent(got.content)
  })
  test("Codex TOML: без инструкции — причина", () => {
    expect(codexAgent("b.toml", { name: "b" }, t)).toEqual({ ok: false, reason: "the agent has no instructions" })
  })
})

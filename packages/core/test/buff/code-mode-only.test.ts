// Переключатель «Экспериментальные → только режим кода» (#1142): чтение, поиск, команды и правки
// уходят из прямых инструментов и остаются внутри `execute`; выключен — доступны оба способа.
import { expect, test } from "bun:test"
import { BuffCodeModeOnly } from "@opencode/core/buff/code-mode-only"
import { CodeModeTool } from "@opencode/core/codemode/tool"
import { patchConfigText } from "@opencode/core/config"
import { SessionSystemPrompt } from "@opencode/core/session/system-prompt"

const event = (names: string[]) => {
  const execute = CodeModeTool.create({ tools: new Map() }, () => {
    throw new Error("not called")
  })
  return {
    tools: Object.fromEntries(
      names.map((name) => [name, { description: name === "execute" ? execute.description : name }]),
    ) as Record<string, { description: string }>,
    system: [{ text: SessionSystemPrompt.make(names) }],
  }
}

test("leaves only Code Mode for files, search, commands and edits", () => {
  const draft = event(["execute", "read", "glob", "grep", "shell", "edit", "write", "patch", "question"])
  BuffCodeModeOnly.apply(draft)
  expect(Object.keys(draft.tools)).toEqual(["execute", "question"])
  // The model is not sent looking for a direct tool that is no longer offered.
  expect(draft.tools.execute!.description).not.toContain("directly")
  expect(draft.system[0]!.text).not.toContain("directly")
  expect(draft.system[0]!.text).toContain("only inside `execute`")
})

test("without Code Mode the direct tools stay: there would be no other way to reach a file", () => {
  const draft = event(["read", "shell", "question"])
  BuffCodeModeOnly.apply(draft)
  expect(Object.keys(draft.tools)).toEqual(["read", "shell", "question"])
})

test("the switch is written into the experimental section and removed by null", () => {
  const on = patchConfigText('{ "experimental": { "subagent_depth": 2 } }\n', { experimental: { code_mode_only: true } })
  expect(JSON.parse(on).experimental).toEqual({ subagent_depth: 2, code_mode_only: true })
  expect(JSON.parse(patchConfigText(on, { experimental: { code_mode_only: null } })).experimental).toEqual({
    subagent_depth: 2,
  })
})

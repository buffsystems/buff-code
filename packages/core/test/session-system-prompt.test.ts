import { expect, test } from "bun:test"
import { SessionSystemPrompt } from "@opencode/core/session/system-prompt"

test("renders the default system prompt instructions", () => {
  const prompt = SessionSystemPrompt.make(["edit", "read", "shell"])
  expect(prompt).not.toContain("${OPENCODE_TOOL_GUIDANCE}")
  expect(prompt).toContain("Use the edit tool for targeted changes to existing text files")
})

// Buff (#1142): results of calls made inside `execute` stay out of the conversation, so the harness
// tells the model to read, search and run commands from there by default.
test("prefers Code Mode for reading, searching and commands when it is offered", () => {
  const line = "from inside `execute` by default"
  expect(SessionSystemPrompt.make(["execute", "read", "shell"])).toContain(line)
  expect(SessionSystemPrompt.make(["read", "shell"])).not.toContain(line)
  expect(SessionSystemPrompt.make(["execute", "question"])).not.toContain(line)
})

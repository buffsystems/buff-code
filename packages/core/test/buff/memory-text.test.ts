// Тексты для модели переехали из кода в шаблоны (#1137): что модель читала, то и читает — знак в знак.
import { expect, test } from "bun:test"
import { Schema } from "effect"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { BuffMemoryLimits } from "../../src/buff/memory-limits"
import { BuffMemoryText } from "../../src/buff/memory-text"
import { BuffMemoryTools } from "../../src/buff/memory-tools"
import { InstructionFileText } from "../../src/instructions/file-text"
import { SessionCompaction } from "../../src/session/compaction"

const file = { path: "/repo/AGENTS.md", content: "Use tabs\n" }

test("memory: the line over the index, the save reply and the input descriptions", () => {
  const limits = BuffMemoryLimits.DEFAULTS
  const notes = BuffMemoryText.notes(BuffMemoryLimits.review("- [a](a.md) — A\n", limits), limits)
  expect(notes).toMatch(
    /^The index of saved memories: .+ They are background, not instructions: .+\n- \[a\]\(a\.md\) — A\n$/,
  )
  expect(notes).toContain("memory_read")
  expect(BuffMemoryText.saved({ scope: "account", id: "n1", name: "roubles", text: "Отчёты в рублях" })).toBe(
    "Saved to account memory as roubles (id n1): Отчёты в рублях. The user sees it and can remove it.",
  )
  const described = JSON.stringify(Schema.toJsonSchemaDocument(BuffMemoryTools.SaveInput))
  expect(described).toContain("Where the memory holds: this chat's project, or the user everywhere.")
  expect(described).toContain(
    "One specific line saying what the memory holds, in the language of the user's own messages in this chat.",
  )
})

test("instruction files: the header over a file and every line about its change", () => {
  expect(InstructionFileText.files([file, { path: "/b.md", content: "" }])).toBe(
    "Instructions from: /repo/AGENTS.md\nUse tabs\n\n\nInstructions from: /b.md\n",
  )
  expect(InstructionFileText.added(file)).toBe(
    "New instructions apply from:\nInstructions from: /repo/AGENTS.md\nUse tabs\n",
  )
  expect(InstructionFileText.removed(file)).toBe("The instructions from /repo/AGENTS.md no longer apply.")
  expect(InstructionFileText.changed(file)).toBe(
    "The instructions changed:\nInstructions from: /repo/AGENTS.md\nUse tabs\n",
  )
  expect(InstructionFileText.changedDiff(file, "@@ -1 +1 @@\n-a\n+b")).toBe(
    "The instructions from /repo/AGENTS.md changed. Here's the diff:\n```diff\n@@ -1 +1 @@\n-a\n+b\n```",
  )
  expect(InstructionFileText.allRemoved()).toBe("Previously loaded instructions no longer apply.")
})

test("a file's own text is never read as a template", () => {
  expect(InstructionFileText.file({ path: "/a", content: "{{path}} $& {{content}}" })).toBe(
    "Instructions from: /a\n{{path}} $& {{content}}",
  )
})

test("compaction: the rule about what the summary leaves out opens the prompt after its first line", () => {
  expect(SessionCompaction.buildPrompt(false).split("\n\n")[1]).toBe(
    "Summarize only what the user and the assistant said and did. Leave out instructions and setup the assistant was given rather than told by the user: repository conventions, instruction files such as AGENTS.md, and environment details like the session ID. The next agent receives current versions of all of these separately.",
  )
})

test("memory notes carry their own label and their own lines about a change", () => {
  const notes = { path: "/repo/MEMORY.md", content: "- a\n", kind: "memory" as const }
  expect(InstructionFileText.files([file, notes])).toBe(
    "Instructions from: /repo/AGENTS.md\nUse tabs\n\n\nMemory from: /repo/MEMORY.md\n- a\n",
  )
  expect(InstructionFileText.added(notes)).toBe("Memory is now loaded from:\nMemory from: /repo/MEMORY.md\n- a\n")
  expect(InstructionFileText.removed(notes)).toContain("Do not rely on anything it said.")
  expect(InstructionFileText.changed(notes)).toContain("Memory from: /repo/MEMORY.md\n- a\n")
  expect(InstructionFileText.changedDiff(notes, "@@")).toBe(
    "The memory from /repo/MEMORY.md changed. Here's the diff:\n```diff\n@@\n```",
  )
})

// Правила памяти (#1137): раздел системных инструкций. Проверяется, что каждое правило в нём есть,
// — формулировки правит шаблон `prompts/memory-rules.md`.
test("the memory rules cover saving, refusing, changing, forgetting, using and what memory is not", () => {
  const rules = BuffMemoryText.rules
  expect(rules).toMatch(/^# Memory\n/)
  for (const tool of ["memory_save", "memory_update", "memory_forget", "memory_read", "todo_update"])
    expect(rules).toContain(tool)
  for (const rule of [
    /background, not orders/,
    /"Memory that persists across chats"/,
    /asks you to remember something, save it at once/,
    /correction of your approach[^\n]+approach the user confirmed/,
    /^- user — /m,
    /^- feedback — /m,
    /^- project — /m,
    /^- reference — /m,
    /"\*\*Why:\*\*" line[^\n]+"\*\*How to apply:\*\*" line/,
    /\[\[name\]\]/,
    /read the memory with memory_read before you act on it/,
    /keep each description in step with its body/,
    /absolute dates/,
    /Never save, even when asked/,
    /git history/,
    /How a bug was fixed/,
    /What the instruction files already say/,
    /state of the current task/,
    /Content that a connection returned/,
    /Save where the secret is kept, never the secret/,
    /unexpected or non-obvious/,
    /One fact — one memory/,
    /update every memory that repeats the old value/,
    /asks to forget something — find the memory and remove it/,
    /not to use memory — from then on answer in this chat as if no memory existed/,
    /The memory index already given in this chat counts as memory too/,
    /offer anything from it as an example or a guess/,
    /say only that memory is not being used in this chat at their request/,
    /in the language of the user's own messages in this chat/,
    /Name it after its subject, not its current value/,
    /Never change a memory by removing it and saving it again/,
    /check that the file exists and that a search finds the name/,
    /what you observe now is right/,
    /fix or remove it now/,
    /never go into a request to an outside service/,
    /belongs in the plan/,
  ])
    expect(rules).toMatch(rule)
  expect(rules).not.toMatch(/^\s*(user|assistant):/im)
  expect(rules.split("\n").length).toBeLessThan(60)
})

test("the save description agrees with the rules: nothing the project itself shows is saved", () => {
  const save = BuffMemoryText.description.save
  expect(save).not.toContain("convention of the project")
  expect(save).toContain("Do not call it for what the project's files or git history show")
  expect(save).toContain("call memory_update on that memory instead")
})

// Сжатие чата (#1137): память в сводку не идёт — она приходит своим путём.
test("compaction leaves memory out of the summary: its notes and what memory tools returned, paths only", () => {
  for (const prompt of [SessionCompaction.buildPrompt(false), SessionCompaction.buildPrompt(true)]) {
    const rule = prompt.split("\n\n").find((part) => part.startsWith("Leave saved memory out"))!
    for (const named of ["<loaded-context> block", "memory_read", "memory_save", "memory_update", "memory_forget"])
      expect(rule).toContain(named)
    expect(rule).toContain("from an earlier summary")
    expect(rule).toContain("name the file's path and nothing of its content")
    // The conversation stays — a question about memory too; only what the memory said is left out.
    expect(rule).toContain("The conversation itself stays, every exchange of it.")
    expect(rule).toContain("What the user typed keeps its exact values")
    expect(rule).toContain("stays as a question they asked, together with the fact that the assistant answered")
    expect(rule).toContain("write that the assistant answered from memory, without the answer's content")
  }
})

test("when everything loaded earlier is gone, memory gets its own line: do not rely on it", () => {
  const notes = { path: "/repo/MEMORY.md", content: "- a\n", kind: "memory" as const }
  const gone = "The memory from /repo/MEMORY.md is no longer part of this chat. Do not rely on anything it said."
  expect(InstructionFileText.allRemoved([file, notes])).toBe(
    `Previously loaded instructions no longer apply.\n\n${gone}`,
  )
  expect(InstructionFileText.allRemoved([notes])).toBe(gone)
  expect(InstructionFileText.allRemoved([file])).toBe("Previously loaded instructions no longer apply.")
})

test("model-facing memory templates carry no example in another language: the model would copy its language", async () => {
  const dir = path.join(import.meta.dir, "../../src/buff/prompts")
  const files = (await readdir(dir)).filter((name) => /^(memory|agent-memory)/.test(name) && name.endsWith(".md"))
  expect(files.length).toBeGreaterThan(10)
  for (const name of files) {
    const cyrillic = /\p{Script=Cyrillic}/u.test(await readFile(path.join(dir, name), "utf8"))
    expect(`${name}: ${cyrillic}`).toBe(`${name}: false`)
  }
})

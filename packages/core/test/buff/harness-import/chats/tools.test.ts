import { describe, expect, test } from "bun:test"
import { HarnessChatsTools } from "../../../../src/buff/harness-import/chats/index"

describe("инструменты источников — инструментами Buff Code (#1138)", () => {
  test("Claude Code: имена и поля входа", () => {
    const { claudeTool } = HarnessChatsTools
    expect(claudeTool("Bash", { command: "ls", description: "List", timeout: 5, run_in_background: true })).toEqual({
      name: "shell",
      input: { command: "ls", description: "List", timeout: 5, background: true },
    })
    expect(claudeTool("Edit", { file_path: "/a", old_string: "x", new_string: "y", replace_all: true })).toEqual({
      name: "edit",
      input: { path: "/a", oldString: "x", newString: "y", replaceAll: true },
    })
    expect(claudeTool("Write", { file_path: "/a", content: "c" })).toEqual({
      name: "write",
      input: { path: "/a", content: "c" },
    })
    expect(claudeTool("Grep", { pattern: "p", glob: "*.ts" })).toEqual({
      name: "grep",
      input: { pattern: "p", include: "*.ts" },
    })
    expect(claudeTool("Glob", { pattern: "**/*.md" }).name).toBe("glob")
    expect(claudeTool("WebFetch", { url: "https://x", prompt: "q" }).name).toBe("webfetch")
    expect(claudeTool("WebSearch", { query: "q" })).toEqual({ name: "websearch", input: { query: "q" } })
    expect(claudeTool("Skill", { skill: "review" })).toEqual({ name: "skill", input: { name: "review" } })
    expect(claudeTool("mcp__github__search", { q: 1 })).toEqual({ name: "mcp__github__search", input: { q: 1 } })
  })

  test("Codex: shell argv, exec_command, скрипт exec, apply_patch, свои имена", () => {
    const { codexTool, commandLine } = HarnessChatsTools
    expect(commandLine(["bash", "-lc", "ls | wc -l"])).toBe("ls | wc -l")
    expect(commandLine(["/bin/zsh", "-c", "pwd"])).toBe("pwd")
    expect(commandLine(["rg", "-n", "a b", "it's"])).toBe(`rg -n 'a b' 'it'\\''s'`)
    expect(codexTool("exec_command", { cmd: "make test", workdir: "/w" })).toEqual({
      name: "shell",
      input: { command: "make test", workdir: "/w" },
    })
    expect(codexTool("exec", 'const r = await tools.exec_command({cmd:"echo \\"hi\\""});\ntext(r.output);')).toEqual({
      name: "shell",
      input: { command: 'echo "hi"' },
    })
    expect(codexTool("exec", "const r = await tools.web__run({q:1}); text(r);").name).toBe("execute")
    const moved = codexTool(
      "apply_patch",
      "*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n@@ ctx\n x\n-y\n+z\n@@\n-q\n*** Delete File: c.ts\n*** End Patch",
    )
    expect(moved.name).toBe("patch")
    expect(moved.metadata?.files).toEqual([
      {
        file: "b.ts",
        patch: "--- a/b.ts\n+++ b/b.ts\n@@ -1,2 +1,2 @@\n x\n-y\n+z\n@@ -4,1 +0,0 @@\n-q\n",
        additions: 1,
        deletions: 2,
        status: "modified",
      },
      { file: "c.ts", patch: "--- a/c.ts\n+++ /dev/null\n", additions: 0, deletions: 0, status: "deleted" },
    ])
    expect(codexTool("view_image", { path: "/p.png" })).toEqual({ name: "read", input: { path: "/p.png" } })
    expect(codexTool("spawn_agent", { task: "t" })).toEqual({ name: "spawn_agent", input: { task: "t" } })
    expect(codexTool("custom_thing", "raw text")).toEqual({ name: "custom_thing", input: { input: "raw text" } })
  })
})

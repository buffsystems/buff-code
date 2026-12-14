// Buff (#1137): импорты `@путь` в файлах инструкций и правила из каталогов rules.
import { describe, expect, test } from "bun:test"
import { InstructionFiles } from "@opencode/core/instructions/files"
import { InstructionImports } from "@opencode/core/instructions/imports"
import { InstructionRules } from "@opencode/core/instructions/rules"

// T24–T27
describe("which paths a file imports", () => {
  const of = (text: string) => InstructionImports.references(text, "/p/docs/AGENTS.md", "/home/u")

  test("relative to the importing file, absolute, and from the home directory", () => {
    expect(of("See @style.md and @../shared/api.md.\n@/etc/team.md\n@~/notes/mine.md\n")).toEqual([
      "/p/docs/style.md",
      "/p/shared/api.md",
      "/etc/team.md",
      "/home/u/notes/mine.md",
    ])
  })

  test("not inside a code span or a fenced block", () => {
    expect(of("Mention `@README.md` literally.\n```\n@inside.md\n```\n~~~\n@also.md\n~~~\n@real.md\n")).toEqual([
      "/p/docs/real.md",
    ])
  })

  test("a space ends the path unless it is escaped; a quoted path is not imported", () => {
    expect(of("@my file.md\n")).toEqual(["/p/docs/my"])
    expect(of("@my\\ file.md\n")).toEqual(["/p/docs/my file.md"])
    expect(of("@\"quoted.md\"\n@'single.md'\n")).toEqual([])
  })

  test("an address or a word glued to text is not an import; a repeated path is listed once", () => {
    expect(of("mail me@example.com\n@a.md and again @a.md\n")).toEqual(["/p/docs/a.md"])
    expect(of("trailing punctuation: @b.md, @c.md.\n")).toEqual(["/p/docs/b.md", "/p/docs/c.md"])
  })
})

describe("following imports", () => {
  const files: Record<string, string> = {
    "/p/AGENTS.md": "root\n@a.md\n@/outside/team.md\n",
    "/p/a.md": "a\n@b.md\n",
    "/p/b.md": "b\n@c.md\n@AGENTS.md\n",
    "/p/c.md": "c\n@d.md\n",
    "/p/d.md": "d\n@e.md\n",
    "/p/e.md": "e\n",
    "/outside/team.md": "team\n@more.md\n",
    "/outside/more.md": "more\n",
  }
  const read = async (path: string) => (path in files ? { real: path, content: files[path]! } : undefined)
  const run = (options: Partial<Parameters<typeof InstructionImports.expand>[1]> = {}) =>
    InstructionImports.expand(
      { path: "/p/AGENTS.md", real: "/p/AGENTS.md", content: files["/p/AGENTS.md"]! },
      { read, home: "/home/u", depth: 4, external: (path) => !path.startsWith("/p/"), approved: false, ...options },
    )

  test("each imported file follows its importer, four hops deep by default, a cycle is cut", async () => {
    const result = await run()
    expect(result.files.map((file) => file.path)).toEqual(["/p/a.md", "/p/b.md", "/p/c.md", "/p/d.md"])
    expect(result.files[0]).toEqual({ path: "/p/a.md", real: "/p/a.md", content: "a\n@b.md\n", from: "/p/AGENTS.md" })
  })

  test("the depth is a setting", async () => {
    expect((await run({ depth: 1 })).files.map((file) => file.path)).toEqual(["/p/a.md"])
    expect((await run({ depth: 5 })).files.map((file) => file.path)).toContain("/p/e.md")
  })

  // T28
  test("a file outside the project is not read until approved — it is listed as waiting", async () => {
    const waiting = await run()
    expect(waiting.external).toEqual(["/outside/team.md"])
    expect(waiting.files.map((file) => file.path)).not.toContain("/outside/team.md")
    const approved = await run({ approved: true })
    expect(approved.files.map((file) => file.path)).toEqual([
      "/p/a.md",
      "/p/b.md",
      "/p/c.md",
      "/p/d.md",
      "/outside/team.md",
      "/outside/more.md",
    ])
    expect(approved.external).toEqual(["/outside/team.md", "/outside/more.md"])
  })

  test("a missing file is skipped", async () => {
    const result = await InstructionImports.expand(
      { path: "/p/x.md", real: "/p/x.md", content: "@nowhere.md\n@e.md\n" },
      { read, home: "/home/u", depth: 4, external: () => false, approved: false },
    )
    expect(result.files.map((file) => file.path)).toEqual(["/p/e.md"])
  })
})

// T31a–c
describe("rules", () => {
  test("a rule without paths loads at the start, its header removed", () => {
    expect(InstructionRules.parse("---\ntitle: Testing\n---\nRun make test.\n")).toEqual({
      content: "Run make test.\n",
    })
    expect(InstructionRules.parse("No header at all.\n")).toEqual({ content: "No header at all.\n" })
  })

  test("paths — a list or one line; other fields are ignored", () => {
    expect(
      InstructionRules.parse('---\npaths:\n  - "src/**/*.ts"\n  - tests/**\nowner: web\n---\nUse strict types.\n'),
    ).toEqual({
      content: "Use strict types.\n",
      paths: ["src/**/*.ts", "tests/**"],
    })
    expect(InstructionRules.parse("---\npaths: src/api/**, docs/*.md\n---\nBody\n").paths).toEqual([
      "src/api/**",
      "docs/*.md",
    ])
  })

  test("a header that does not parse is ignored: the rule loads as one without paths", () => {
    const parsed = InstructionRules.parse("---\npaths: [unclosed\n  : :\n---\nBody\n")
    expect(parsed.paths).toBeUndefined()
    expect(parsed.content).toBe("Body\n")
  })

  test("a rule with paths matches the files its patterns name, relative to the project", () => {
    const matches = InstructionRules.matcher(["src/**/*.{ts,tsx}", "docs/*.md"], InstructionFiles.DEFAULTS)
    expect(matches("src/app/main.tsx")).toBe(true)
    expect(matches("docs/guide.md")).toBe(true)
    expect(matches("docs/deep/guide.md")).toBe(false)
    expect(matches("lib/main.ts")).toBe(false)
  })

  test("brace groups share one budget; a pattern past it is used unexpanded and matches nothing", () => {
    const budget = { rulesMaxExpandedPatterns: 3, rulesMaxExpandedBytes: 4 * 1024 * 1024 }
    const matches = InstructionRules.matcher(["a/*.{ts,tsx}", "{b,c}/{d,e}/*.md", "plain/**"], budget)
    expect(matches("a/x.tsx")).toBe(true)
    expect(matches("b/d/x.md")).toBe(false)
    // Шаблон без скобок в бюджет не входит.
    expect(matches("plain/x")).toBe(true)
    expect(InstructionFiles.DEFAULTS.rulesMaxExpandedPatterns).toBe(1000)
    expect(InstructionFiles.DEFAULTS.rulesMaxExpandedBytes).toBe(4 * 1024 * 1024)
  })

  test("user rules come before project rules; files of one directory go by name", () => {
    expect(
      InstructionRules.ordered([
        { path: "/p/.buff/rules/b.md", scope: "project" },
        { path: "/cfg/rules/z.md", scope: "global" },
        { path: "/p/.buff/rules/a/x.md", scope: "project" },
        { path: "/p/.claude/rules/a.md", scope: "project" },
      ]).map((rule) => rule.path),
    ).toEqual(["/cfg/rules/z.md", "/p/.buff/rules/a/x.md", "/p/.buff/rules/b.md", "/p/.claude/rules/a.md"])
  })
})

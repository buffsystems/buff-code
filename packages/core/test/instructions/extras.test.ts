// Buff (#1137): импорты и правила на диске — проверки T24–T28, T31a–c задания.
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { InstructionExtras } from "@opencode/core/instructions/extras"
import { InstructionFiles } from "@opencode/core/instructions/files"

const at: { root: string } = { root: "" }
const place = (name: string) => path.join(at.root, name)
const put = async (files: Record<string, string>) => {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(place(name)), { recursive: true })
    await writeFile(place(name), content)
  }
}
beforeEach(async () => {
  at.root = await realpath(await mkdtemp(path.join(tmpdir(), "buff-extras-")))
})
afterEach(() => rm(at.root, { recursive: true, force: true }))

const settings = InstructionFiles.settings([])
const file = (name: string, content: string, scope: InstructionFiles.Scope = "project") => ({
  path: place(name),
  real: place(name),
  content,
  scope,
})

describe("imports on disk", () => {
  test("an imported file follows its importer; an outside one waits for approval and is not read", async () => {
    await put({ "p/docs/style.md": "<!-- note -->\nstyle rules", "out/team.md": "team secret" })
    const root = file("p/AGENTS.md", `@docs/style.md\n@${place("out/team.md")}\n`)
    const context = { settings, home: place("home"), project: place("p") }
    const waiting = await InstructionExtras.withImports([root], { ...context, approved: false })
    expect(waiting.files.map((item) => [item.path, item.content, item.scope])).toEqual([
      [root.path, root.content, "project"],
      [place("p/docs/style.md"), "style rules", "project"],
    ])
    expect(waiting.external).toEqual([place("out/team.md")])

    const approved = await InstructionExtras.withImports([root], { ...context, approved: true })
    expect(approved.files.map((item) => item.content)).toContain("team secret")
    expect(approved.external).toEqual([place("out/team.md")])
  })

  test("the user's own file imports from anywhere without asking", async () => {
    await put({ "home/notes.md": "mine" })
    const result = await InstructionExtras.withImports([file("cfg/AGENTS.md", "@~/notes.md\n", "global")], {
      settings,
      home: place("home"),
      project: place("p"),
      approved: false,
    })
    expect(result.files.map((item) => [item.content, item.scope])).toEqual([
      ["@~/notes.md\n", "global"],
      ["mine", "global"],
    ])
    expect(result.external).toEqual([])
  })
})

describe("rules on disk", () => {
  const context = () => ({ settings, config: place("cfg"), home: place("home"), project: place("p") })

  test("user rules, then project rules, nested directories too; a rule with paths waits for its file", async () => {
    await put({
      "cfg/rules/mine.md": "user rule",
      "p/.buff/rules/testing.md": "---\ntitle: t\n---\nproject rule",
      "p/.buff/rules/web/react.md": "---\npaths:\n  - web/**/*.tsx\n---\nreact rule",
      "p/.buff/rules/notes.txt": "not a rule",
      // Есть наш каталог правил — чужой не читается.
      "p/.claude/rules/other.md": "other client",
    })
    const found = await InstructionExtras.rules(context())
    expect(found.startup.map((rule) => [rule.path, rule.content, rule.scope])).toEqual([
      [place("cfg/rules/mine.md"), "user rule", "global"],
      [place("p/.buff/rules/testing.md"), "project rule", "project"],
    ])
    expect(found.conditional).toEqual([{ path: place("p/.buff/rules/web/react.md"), paths: ["web/**/*.tsx"], scope: "project" }])
    expect(
      InstructionExtras.matching(found.conditional, place("p/web/app/main.tsx"), place("p"), settings.limits),
    ).toEqual([place("p/.buff/rules/web/react.md")])
    expect(InstructionExtras.matching(found.conditional, place("p/api/main.ts"), place("p"), settings.limits)).toEqual(
      [],
    )
    expect(InstructionExtras.matching(found.conditional, place("web/x.tsx"), place("p"), settings.limits)).toEqual([])
  })

  test("the other client's rules are read where we have none, beside ours in `both`, never in `none`", async () => {
    await put({ "p/.claude/rules/a.md": "theirs", "home/.claude/rules/u.md": "their user" })
    const contents = async (compat: InstructionFiles.Compat) =>
      (await InstructionExtras.rules({ ...context(), settings: { ...settings, compat } })).startup.map(
        (rule) => rule.content,
      )
    expect(await contents("fallback")).toEqual(["their user", "theirs"])
    expect(await contents("none")).toEqual([])
    await put({ "p/.buff/rules/b.md": "ours" })
    expect(await contents("fallback")).toEqual(["their user", "ours"])
    expect(await contents("both")).toEqual(["their user", "ours", "theirs"])
  })
})

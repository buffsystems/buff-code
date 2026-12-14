// Buff (#1137): which instruction files are read, in what order, and how their content is prepared.
import { describe, expect, test } from "bun:test"
import { InstructionFiles } from "@opencode/core/instructions/files"
import { InstructionTouched } from "@opencode/core/instructions/touched"

const found = (...paths: string[]) => new Set(paths)

describe("names and order", () => {
  test("in a directory: the project's files, then the user's private ones", () => {
    expect(InstructionFiles.inDirectory("/p").map((item) => [item.path, item.scope, item.compat ?? false])).toEqual([
      ["/p/AGENTS.md", "project", false],
      ["/p/.buff/AGENTS.md", "project", false],
      ["/p/CLAUDE.md", "project", true],
      ["/p/.claude/CLAUDE.md", "project", true],
      ["/p/AGENTS.local.md", "local", false],
      ["/p/CLAUDE.local.md", "local", true],
    ])
  })

  test("directories go from the top one down to the working directory", () => {
    expect(InstructionFiles.chain("/home/u/code/shop/api", "/home/u/code")).toEqual([
      "/home/u/code",
      "/home/u/code/shop",
      "/home/u/code/shop/api",
    ])
    expect(InstructionFiles.chain("/p", "/p")).toEqual(["/p"])
  })

  // T21, T23: user → project (top down) → local, per directory.
  test("the startup order: the user's own, then each directory top-down with its private file last", () => {
    const candidates = InstructionFiles.startup({ global: ["/cfg/AGENTS.md"], directories: ["/p", "/p/api"] })
    const exists = found(
      "/cfg/AGENTS.md",
      "/p/AGENTS.md",
      "/p/AGENTS.local.md",
      "/p/api/AGENTS.md",
      "/p/api/AGENTS.local.md",
    )
    expect(InstructionFiles.select(candidates, exists, "fallback").map((item) => [item.path, item.scope])).toEqual([
      ["/cfg/AGENTS.md", "global"],
      ["/p/AGENTS.md", "project"],
      ["/p/AGENTS.local.md", "local"],
      ["/p/api/AGENTS.md", "project"],
      ["/p/api/AGENTS.local.md", "local"],
    ])
  })

  // T22: both project files of one directory are loaded, the one in the root first.
  test("AGENTS.md and .buff/AGENTS.md of one directory are both read, the plain one first", () => {
    const candidates = InstructionFiles.startup({ global: [], directories: ["/p"] })
    expect(
      InstructionFiles.select(candidates, found("/p/.buff/AGENTS.md", "/p/AGENTS.md"), "fallback").map(
        (item) => item.path,
      ),
    ).toEqual(["/p/AGENTS.md", "/p/.buff/AGENTS.md"])
  })
})

// T34, T35 mirrored for our primary name: the other client's files are the fallback.
describe("the other client's names", () => {
  const candidates = InstructionFiles.startup({
    global: ["/cfg/AGENTS.md", "/home/u/.claude/CLAUDE.md"],
    directories: ["/p", "/p/api"],
  })
  const paths = (exists: Set<string>, mode: InstructionFiles.Compat) =>
    InstructionFiles.select(candidates, exists, mode).map((item) => item.path)

  test("fallback: read when no file of ours is found in the working directory or above", () => {
    expect(paths(found("/p/CLAUDE.md", "/p/.claude/CLAUDE.md", "/p/api/CLAUDE.local.md"), "fallback")).toEqual([
      "/p/CLAUDE.md",
      "/p/.claude/CLAUDE.md",
      "/p/api/CLAUDE.local.md",
    ])
  })

  test("fallback: one file of ours anywhere in the chain, and the other names are not read", () => {
    expect(paths(found("/p/CLAUDE.md", "/p/api/AGENTS.local.md"), "fallback")).toEqual(["/p/api/AGENTS.local.md"])
  })

  test("fallback: the user's own files are judged apart — theirs do not hide the project's, nor the reverse", () => {
    expect(paths(found("/cfg/AGENTS.md", "/home/u/.claude/CLAUDE.md", "/p/CLAUDE.md"), "fallback")).toEqual([
      "/cfg/AGENTS.md",
      "/p/CLAUDE.md",
    ])
    expect(paths(found("/home/u/.claude/CLAUDE.md", "/p/AGENTS.md", "/p/CLAUDE.md"), "fallback")).toEqual([
      "/home/u/.claude/CLAUDE.md",
      "/p/AGENTS.md",
    ])
  })

  test("both: read beside ours, ours first in each directory; none: never", () => {
    const exists = found("/p/CLAUDE.md", "/p/AGENTS.md", "/p/CLAUDE.local.md", "/p/AGENTS.local.md")
    expect(paths(exists, "both")).toEqual(["/p/AGENTS.md", "/p/CLAUDE.md", "/p/AGENTS.local.md", "/p/CLAUDE.local.md"])
    expect(paths(exists, "none")).toEqual(["/p/AGENTS.md", "/p/AGENTS.local.md"])
    expect(paths(found("/p/CLAUDE.md"), "none")).toEqual([])
  })
})

describe("the same content is loaded once", () => {
  const file = (path: string, content: string, real = path) => ({ path, real, content })
  test("a link to a file already loaded, and a file with identical content, are skipped", () => {
    const kept = InstructionFiles.unique([
      file("/p/AGENTS.md", "rules"),
      file("/p/CLAUDE.md", "rules", "/p/AGENTS.md"),
      file("/p/api/AGENTS.md", "rules"),
      file("/p/api/AGENTS.local.md", "mine"),
      file("/p/empty-a.md", ""),
      file("/p/empty-b.md", ""),
    ])
    expect(kept.map((item) => item.path)).toEqual([
      "/p/AGENTS.md",
      "/p/api/AGENTS.local.md",
      "/p/empty-a.md",
      "/p/empty-b.md",
    ])
  })
})

// T31
describe("HTML comments", () => {
  test("block comments are removed, whether on one line or several", () => {
    expect(
      InstructionFiles.stripComments("# Rules\n<!-- for maintainers -->\nUse tabs.\n\n<!--\nlong\nnote\n-->\nDone.\n"),
    ).toBe("# Rules\nUse tabs.\n\nDone.\n")
  })

  test("a comment inside a code block stays; so does one inside a line of text", () => {
    const text =
      "```html\n<!-- keep -->\n```\n\n~~~\n<!-- keep too -->\n~~~\n\n    <!-- indented code -->\n\nText <!-- inline --> goes on.\n"
    expect(InstructionFiles.stripComments(text)).toBe(text)
  })

  test("text after the end of a comment is kept; an unclosed comment runs to the end", () => {
    expect(InstructionFiles.stripComments("<!-- a --> kept\nnext\n")).toBe("kept\nnext\n")
    expect(InstructionFiles.stripComments("before\n<!-- never closed\nlost\n")).toBe("before\n")
    expect(InstructionFiles.stripComments("no comments\n")).toBe("no comments\n")
  })
})

// T32
describe("exclusions", () => {
  test("a pattern is matched against the absolute path, or against where a link leads", () => {
    const excluded = InstructionFiles.excluder(["**/vendor/**/AGENTS.md", "/p/legacy/CLAUDE.md"])
    expect(excluded("/p/vendor/lib/AGENTS.md")).toBe(true)
    expect(excluded("/p/legacy/CLAUDE.md")).toBe(true)
    expect(excluded("/p/AGENTS.md")).toBe(false)
    expect(excluded("/p/link.md", "/p/vendor/x/AGENTS.md")).toBe(true)
    expect(InstructionFiles.excluder([])("/p/AGENTS.md")).toBe(false)
  })
})

// T29, T30, T30a, T30c
describe("sizes", () => {
  const limits = InstructionFiles.DEFAULTS
  test("the defaults are those of the specification", () => {
    expect(limits).toEqual({
      maxFileBytes: 4 * 1024 * 1024,
      startupWarnChars: 40_000,
      onDemandMaxChars: 40_000,
      importDepth: 4,
      rulesMaxExpandedPatterns: 1000,
      rulesMaxExpandedBytes: 4 * 1024 * 1024,
    })
  })

  test("the startup set is warned about only past the combined limit", () => {
    const of = (...sizes: number[]) =>
      InstructionFiles.startupWarning(
        sizes.map((size, i) => ({ path: `/p/${i}.md`, content: "x".repeat(size) })),
        limits,
      )
    expect(of(20_000, 20_000)).toBeUndefined()
    expect(of(40_001)).toEqual({ kind: "startup-size", chars: 40_001, limit: 40_000 })
    expect(of(30_000, 10_001)).toEqual({ kind: "startup-size", chars: 40_001, limit: 40_000 })
  })

  test("a file loaded on demand is cut at the limit, on a line where it can, and says how to read the rest", () => {
    const short = InstructionFiles.onDemand("/p/api/AGENTS.md", "rules\n", limits)
    expect(short).toEqual({ content: "rules\n", cut: false })
    const long = InstructionFiles.onDemand("/p/api/AGENTS.md", "line\n".repeat(10_000), limits)
    expect(long.cut).toBe(true)
    expect(long.content.length).toBe(40_000)
    expect(long.content.endsWith("line\n")).toBe(true)
    expect(InstructionFiles.onDemand("/p/x.md", "y".repeat(50_000), limits).content.length).toBe(40_000)
  })
})

// §6.14
describe("links", () => {
  test("a network path is never followed", () => {
    for (const target of [
      "//server/share/AGENTS.md",
      "\\\\server\\share\\AGENTS.md",
      "/net/host/AGENTS.md",
      "/Network/x/AGENTS.md",
    ])
      expect(InstructionFiles.networkPath(target)).toBe(true)
    for (const target of [
      "/home/u/AGENTS.md",
      "\\\\wsl$\\Ubuntu\\home\\AGENTS.md",
      "/network-notes/AGENTS.md",
      "../AGENTS.md",
    ])
      expect(InstructionFiles.networkPath(target)).toBe(false)
  })
})

// §6.3: чтение командой оболочки считается чтением.
describe("shell commands that read a file", () => {
  test("cat, head and the like on a single file name that file", () => {
    expect(InstructionTouched.shellReads("cat api/tests/a.ts")).toEqual(["api/tests/a.ts"])
    expect(InstructionTouched.shellReads("head -n 20 'api/my file.ts'")).toEqual(["api/my file.ts"])
    expect(InstructionTouched.shellReads("tail -c 100 log.txt | grep x")).toEqual(["log.txt"])
    expect(InstructionTouched.shellReads("cd api && cat a.ts; less b.ts")).toEqual(["a.ts", "b.ts"])
  })

  test("several files, no file, or another command name nothing", () => {
    expect(InstructionTouched.shellReads("cat a.ts b.ts")).toEqual([])
    expect(InstructionTouched.shellReads("cat")).toEqual([])
    expect(InstructionTouched.shellReads("rm a.ts")).toEqual([])
    expect(InstructionTouched.shellReads("echo cat a.ts")).toEqual([])
    expect(InstructionTouched.shellReads("cat $FILE")).toEqual([])
  })
})

describe("sources", () => {
  // #1137, T18 / T57f / T57g: whose instruction files are read is a setting; memory is not part of it.
  test("the config names the sources; the environment outranks it; none switches all of them off", () => {
    const of = (sources: readonly ("user" | "project" | "local")[] | undefined, env?: string) =>
      InstructionFiles.settings([{ sources }], undefined, {}, env).sources
    expect(of(["user", "project"])).toEqual({ user: true, project: true, local: false })
    expect(of(["user", "local"])).toEqual({ user: true, project: false, local: true })
    expect(of([])).toEqual({ user: false, project: false, local: false })
    expect(of(undefined, "project")).toEqual({ user: false, project: true, local: false })
    expect(of(["user", "project", "local"], "none")).toEqual({ user: false, project: false, local: false })
    expect(of(["user"], " User , local ")).toEqual({ user: true, project: false, local: true })
    // An unreadable value changes nothing.
    expect(of(["user"], "everything")).toEqual({ user: true, project: false, local: false })
    const settings = InstructionFiles.settings([{ sources: ["project"] }])
    expect(InstructionFiles.allowed(settings, "project")).toBe(true)
    expect(InstructionFiles.allowed(settings, "global")).toBe(false)
    expect(InstructionFiles.allowed(settings, "local")).toBe(false)
  })
})

describe("settings", () => {
  test("defaults; a later config file wins; exclusions add up across files", () => {
    expect(InstructionFiles.settings([])).toEqual({
      compat: "fallback",
      exclude: [],
      limits: InstructionFiles.DEFAULTS,
      extraDirectories: false,
      sources: { user: true, project: true, local: true },
    })
    const merged = InstructionFiles.settings([
      { compat: "both", exclude: ["**/a.md"], max_file_bytes: 1000, on_demand_max_chars: 500 },
      undefined,
      { compat: "none", exclude: ["**/b.md", "**/a.md"], startup_warn_chars: 9, import_depth: 2 },
    ])
    expect(merged).toEqual({
      compat: "none",
      exclude: ["**/a.md", "**/b.md"],
      limits: {
        ...InstructionFiles.DEFAULTS,
        maxFileBytes: 1000,
        startupWarnChars: 9,
        onDemandMaxChars: 500,
        importDepth: 2,
      },
      extraDirectories: false,
      sources: { user: true, project: true, local: true },
    })
  })

  // Пределы оператора облачной машины (BUFF_CLOUD_LIMITS) главнее конфигурации — как у оглавления памяти.
  test("the operator's machine limits win over the config; a value that is not a positive whole number is ignored", () => {
    const got = InstructionFiles.settings([{ max_file_bytes: 1000, import_depth: 2 }], undefined, {
      instructionFileMaxBytes: 500,
      instructionStartupWarnChars: 7,
      instructionOnDemandMaxChars: 8,
      instructionImportDepth: -1,
      instructionRulesMaxExpandedPatterns: 9,
      instructionRulesMaxExpandedBytes: "many",
    })
    expect(got.limits).toEqual({
      maxFileBytes: 500,
      startupWarnChars: 7,
      onDemandMaxChars: 8,
      importDepth: 2,
      rulesMaxExpandedPatterns: 9,
      rulesMaxExpandedBytes: InstructionFiles.DEFAULTS.rulesMaxExpandedBytes,
    })
    expect(Object.values(InstructionFiles.MACHINE_KEYS)).toEqual([
      "instructionFileMaxBytes",
      "instructionStartupWarnChars",
      "instructionOnDemandMaxChars",
      "instructionImportDepth",
      "instructionRulesMaxExpandedPatterns",
      "instructionRulesMaxExpandedBytes",
    ])
  })

  test("additional directories are read only when the config or the environment says so", () => {
    expect(InstructionFiles.settings([{ extra_directories: true }]).extraDirectories).toBe(true)
    expect(InstructionFiles.settings([], "1").extraDirectories).toBe(true)
    expect(InstructionFiles.settings([], "0").extraDirectories).toBe(false)
  })
})

// §6.3: файлы подкаталога подгружаются и при записи, правке и чтении командой оболочки.
describe("files a tool call touched", () => {
  test("a write and an edit name their file; a patch — every file it adds, updates or moves to", () => {
    expect(InstructionTouched.files("write", { path: "api/a.ts", content: "x" }, "/p")).toEqual(["/p/api/a.ts"])
    expect(InstructionTouched.files("edit", { path: "/p/api/b.ts" }, "/p")).toEqual(["/p/api/b.ts"])
    const patchText =
      "*** Begin Patch\n*** Add File: api/new.ts\n+x\n*** Update File: web/app.ts\n*** Move to: web/main.ts\n*** Delete File: old.ts\n*** End Patch"
    expect(InstructionTouched.files("patch", { patchText }, "/p")).toEqual([
      "/p/api/new.ts",
      "/p/web/app.ts",
      "/p/web/main.ts",
    ])
  })

  test("a shell command names the file it reads, relative to where it runs", () => {
    expect(InstructionTouched.files("shell", { command: "cat tests/a.ts", workdir: "api" }, "/p")).toEqual([
      "/p/api/tests/a.ts",
    ])
    expect(InstructionTouched.files("shell", { command: "head -n 5 api/a.ts" }, "/p")).toEqual(["/p/api/a.ts"])
    expect(InstructionTouched.files("shell", { command: "ls api" }, "/p")).toEqual([])
  })

  test("other tools and malformed input name nothing", () => {
    expect(InstructionTouched.files("grep", { path: "api" }, "/p")).toEqual([])
    expect(InstructionTouched.files("write", undefined, "/p")).toEqual([])
    expect(InstructionTouched.files("write", { path: 5 }, "/p")).toEqual([])
  })
})

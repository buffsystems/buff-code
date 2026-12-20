// #1174: where a person's Claude Code is, on macOS, Windows and Linux. It is installed in many
// ways (its own installer, npm, Homebrew, bun, volta) and a program started by the system — not
// from a terminal — often has a PATH without those folders.
import { describe, expect, test } from "bun:test"
import path from "node:path"
import { ClaudeLocate } from "../../../src/buff/claude/locate"

const find = (input: {
  platform: NodeJS.Platform
  env?: Record<string, string | undefined>
  home: string
  files?: string[]
  inPath?: string
}) =>
  ClaudeLocate.locate({
    platform: input.platform,
    env: input.env ?? {},
    home: input.home,
    exists: (file) => (input.files ?? []).includes(file),
    which: () => input.inPath,
  })

describe("where Claude Code is installed", () => {
  test("a program named by BUFF_CLAUDE_BIN is the only one looked at", () => {
    const env = { BUFF_CLAUDE_BIN: "/opt/my tools/claude" }
    expect(find({ platform: "linux", env, home: "/home/u", files: ["/opt/my tools/claude"] })).toBe(
      "/opt/my tools/claude",
    )
    expect(find({ platform: "linux", env, home: "/home/u", inPath: "/usr/bin/claude" })).toBeUndefined()
  })

  test("the PATH comes first: it is the person's own choice among several installs", () => {
    expect(
      find({
        platform: "darwin",
        home: "/Users/anna",
        inPath: "/Users/anna/.nvm/versions/node/v22.1.0/bin/claude",
        files: ["/Users/anna/.local/bin/claude"],
      }),
    ).toBe("/Users/anna/.nvm/versions/node/v22.1.0/bin/claude")
  })

  test("macOS without it in PATH: its own installer's folder, Homebrew on either chip", () => {
    const home = "/Users/Анна Петрова"
    expect(find({ platform: "darwin", home, files: [`${home}/.local/bin/claude`] })).toBe(`${home}/.local/bin/claude`)
    expect(find({ platform: "darwin", home, files: ["/opt/homebrew/bin/claude"] })).toBe("/opt/homebrew/bin/claude")
    expect(find({ platform: "darwin", home, files: ["/usr/local/bin/claude"] })).toBe("/usr/local/bin/claude")
    expect(find({ platform: "darwin", home })).toBeUndefined()
  })

  test("Linux without it in PATH: the installer's folder, npm's, bun's, volta's, Linuxbrew", () => {
    const home = "/home/dev"
    for (const file of [
      `${home}/.local/bin/claude`,
      `${home}/.npm-global/bin/claude`,
      `${home}/.bun/bin/claude`,
      `${home}/.volta/bin/claude`,
      "/home/linuxbrew/.linuxbrew/bin/claude",
      "/usr/bin/claude",
    ])
      expect(find({ platform: "linux", home, files: [file] })).toBe(file)
  })

  test("Windows: the installer's claude.exe in the profile, npm's claude.cmd in AppData — names with spaces and Cyrillic", () => {
    const home = "C:\\Users\\Иван Петров"
    const env = { APPDATA: `${home}\\AppData\\Roaming`, LOCALAPPDATA: `${home}\\AppData\\Local` }
    const exe = `${home}\\.local\\bin\\claude.exe`
    const cmd = `${home}\\AppData\\Roaming\\npm\\claude.cmd`
    expect(find({ platform: "win32", env, home, files: [exe, cmd] })).toBe(exe)
    expect(find({ platform: "win32", env, home, files: [cmd] })).toBe(cmd)
    // No AppData in the environment — nothing is guessed from a missing variable.
    expect(find({ platform: "win32", home, files: [cmd] })).toBeUndefined()
  })

  test("a config folder moved by CLAUDE_CONFIG_DIR carries its local install with it", () => {
    const env = { CLAUDE_CONFIG_DIR: "/data/claude-home" }
    expect(find({ platform: "linux", env, home: "/home/u", files: ["/data/claude-home/local/claude"] })).toBe(
      "/data/claude-home/local/claude",
    )
    expect(find({ platform: "linux", home: "/home/u", files: ["/home/u/.claude/local/claude"] })).toBe(
      "/home/u/.claude/local/claude",
    )
  })

  test("the folders are joined by the rules of the system asked about, not of the one running the test", () => {
    expect(ClaudeLocate.places("win32", {}, "C:\\Users\\u")[0]).toBe(
      path.win32.join("C:\\Users\\u", ".local", "bin", "claude.exe"),
    )
    expect(ClaudeLocate.places("linux", {}, "/home/u")[0]).toBe("/home/u/.local/bin/claude")
  })
})

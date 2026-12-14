import { describe, expect, test } from "bun:test"
import {
  baseName,
  homes,
  projectDirCandidates,
  samePath,
  sanitize,
  shortPath,
} from "../../../src/buff/harness-import/homes"

describe("где Claude Code и Codex (#1138)", () => {
  test("по умолчанию — в доме", () => {
    expect(homes({}, "/home/me")).toEqual({
      home: "/home/me",
      claude: "/home/me/.claude",
      claudeJson: "/home/me/.claude.json",
      codex: "/home/me/.codex",
    })
  })
  test("CLAUDE_CONFIG_DIR переносит и каталог, и .claude.json; CODEX_HOME — каталог Codex", () => {
    expect(homes({ CLAUDE_CONFIG_DIR: "/cfg/claude", CODEX_HOME: "/cfg/codex" }, "/home/me")).toEqual({
      home: "/home/me",
      claude: "/cfg/claude",
      claudeJson: "/cfg/claude/.claude.json",
      codex: "/cfg/codex",
    })
  })
  test("Windows: пути с буквой диска собираются по правилам Windows", () => {
    expect(homes({}, "C:\\Users\\me")).toEqual({
      home: "C:\\Users\\me",
      claude: "C:\\Users\\me\\.claude",
      claudeJson: "C:\\Users\\me\\.claude.json",
      codex: "C:\\Users\\me\\.codex",
    })
    expect(homes({ CLAUDE_CONFIG_DIR: "D:\\claude" }, "C:\\Users\\me").claudeJson).toBe("D:\\claude\\.claude.json")
  })
})

describe("пути (#1138)", () => {
  test("в доме — с ~, на Windows без различия регистра", () => {
    expect(shortPath("/home/me", "/home/me/work/app")).toBe("~/work/app")
    expect(shortPath("/home/me", "/home/meow")).toBe("/home/meow")
    expect(shortPath("/home/me", "/home/me")).toBe("~")
    expect(shortPath("C:\\Users\\Me", "c:\\users\\me\\proj")).toBe("~\\proj")
  })
  test("один путь: косая черта в конце и регистр Windows не важны", () => {
    expect(samePath("/a/b/", "/a/b")).toBe(true)
    expect(samePath("/a/b", "/a/B")).toBe(false)
    expect(samePath("C:\\Users\\Me\\", "c:/users/me")).toBe(true)
  })
  test("имя проекта — последняя часть пути, и у Windows-пути", () => {
    expect(baseName("/home/me/shop-api")).toBe("shop-api")
    expect(baseName("C:\\Users\\me\\proj")).toBe("proj")
  })
})

describe("каталог проекта в ~/.claude/projects (#1138)", () => {
  test("всё, кроме латиницы и цифр, — дефис; Windows-путь — тоже", () => {
    expect(sanitize("/home/me/my.app")).toBe("-home-me-my-app")
    expect(sanitize("C:\\Users\\me\\proj")).toBe("C--Users-me-proj")
  })
  test("короткий путь — точное имя", () => {
    expect(projectDirCandidates(["-a-b", "-a-b-c"], "/a/b")).toEqual(["-a-b"])
  })
  test("путь длиннее 200 знаков — по первым 200 и отпечатку после дефиса", () => {
    const long = `/w/${"x".repeat(250)}`
    const cut = sanitize(long).slice(0, 200)
    expect(projectDirCandidates([`${cut}-abc12`, `${cut}x`, "-other"], long)).toEqual([`${cut}-abc12`])
  })
})

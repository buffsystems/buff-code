import { describe, expect, test } from "bun:test"
import { BuffChildEnv } from "../../src/buff/child-env"

// #1176: команда, терминал, сервер MCP и сценарий рабочего дерева видят Buff Code под его именами.
describe("окружение запускаемых процессов", () => {
  const host = {
    PATH: "/bin",
    TERM: "dumb",
    BUFF_CONFIG_DIR: "/cfg",
    OPENCODE_CONFIG_DIR: "/cfg",
    OPENCODE_CLIENT: "cli",
  }

  test("терминал и команда: BUFF_TERMINAL, апстримных имён нет", () => {
    expect(BuffChildEnv.terminal(host)).toEqual({
      PATH: "/bin",
      TERM: "xterm-256color",
      BUFF_CONFIG_DIR: "/cfg",
      BUFF_TERMINAL: "1",
    })
  })

  test("сценарий рабочего дерева: свои имена, а прежние — для уже написанных сценариев", () => {
    expect(BuffChildEnv.worktree(host, "/src", "/src-feature")).toEqual({
      OPENCODE_CONFIG_DIR: undefined,
      OPENCODE_CLIENT: undefined,
      BUFF_WORKTREE_BASE: "/src",
      BUFF_WORKTREE_PATH: "/src-feature",
      OPENCODE_WORKTREE_BASE: "/src",
      OPENCODE_WORKTREE_PATH: "/src-feature",
    })
    expect(Object.keys(BuffChildEnv.worktree(host, "/src", "/src-feature"))).toContain("OPENCODE_CLIENT")
  })

  test("сервер MCP: объявленное в настройках доходит, апстримные имена хоста гасятся", () => {
    const env = BuffChildEnv.mcp(host, { TOKEN: "t", OPENCODE_CLIENT: "задано человеком" }, false)
    expect(env).toEqual({ OPENCODE_CONFIG_DIR: undefined, TOKEN: "t", OPENCODE_CLIENT: "задано человеком" })
    expect(Object.keys(env)).toContain("OPENCODE_CONFIG_DIR")
  })

  test("сам Buff Code в роли сервера MCP получает окружение целиком", () => {
    expect(Object.keys(BuffChildEnv.mcp(host, { TOKEN: "t" }, true))).toEqual(["TOKEN"])
  })
})

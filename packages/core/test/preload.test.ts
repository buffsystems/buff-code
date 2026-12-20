import { describe, expect, test } from "bun:test"
import os from "os"
import path from "path"
import { Global } from "@opencode/util/global"
import { ClaudeCli } from "../src/buff/claude/cli"

describe("Core test environment", () => {
  test("does not launch an installed Claude Code (#1174)", () => {
    expect(ClaudeCli.binary()).toBeUndefined()
  })

  test("disables public npm security audits", () => {
    expect(process.env.NPM_CONFIG_AUDIT).toBe("false")
  })

  test("pins a system language that is neither Russian nor English (#713)", () => {
    expect(process.env.LANG).toBe("C.UTF-8")
    expect(process.env.LANGUAGE).toBeUndefined()
    expect(process.env.LC_ALL).toBeUndefined()
  })

  test("isolates global home and XDG roots", () => {
    const home = process.env.OPENCODE_TEST_HOME
    expect(home).toBeDefined()
    if (!home) return

    expect(os.homedir()).toBe(home)
    expect(Global.Path.home).toBe(home)
    // Buff Code's own directories (#377): the brand's app dir, never upstream's «opencode».
    expect(Global.Path.config).toBe(path.join(home, ".config", "buff"))
    expect(Global.Path.data).toBe(path.join(home, ".local", "share", "buff"))
    expect(Global.Path.cache).toBe(path.join(home, ".cache", "buff"))
    expect(Global.Path.state).toBe(path.join(home, ".local", "state", "buff"))
    expect(os.tmpdir()).toBe(path.join(home, "tmp"))
    expect(process.env.OPENCODE_CONFIG_DIR).toBe(Global.Path.config)
    expect(process.env.OPENCODE_CONFIG).toBeUndefined()
    expect(process.env.OPENCODE_CONFIG_CONTENT).toBeUndefined()
    expect(process.env.AWS_REGION).toBeUndefined()
    expect(process.env.GOOGLE_VERTEX_PROJECT).toBeUndefined()
    expect(process.env.NPM_CONFIG_REGISTRY).toBeUndefined()
    expect(process.env.UIDOTSH_AUTHORIZATION).toBeUndefined()
    if (process.env.RECORD !== "true") expect(process.env.OPENAI_API_KEY).toBeUndefined()
  })
})

// Word, Excel, PowerPoint (#1118): встроенный навык и MCP-сервер на приложение; сервер — сам
// Buff Code, выключатель — навык.
import { describe, expect, test } from "bun:test"
import { Office } from "@opencode/office"
import type { Mcp } from "@opencode/schema/mcp"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffOffice } from "@opencode/core/buff/office"

const servers = (initial: Record<string, Mcp.ServerConfig> = {}) => {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get: (name: string) => map.get(name),
    set: (name: string, config: Mcp.ServerConfig) => void map.set(name, config),
    remove: (name: string) => void map.delete(name),
  }
}

describe("BuffOffice (#1118)", () => {
  test("every app gets its server, run by Buff Code itself and outside Code Mode", () => {
    const editor = servers()
    BuffOffice.place(editor, () => false)
    expect([...editor.map.keys()]).toEqual([...Office.APPS])
    expect(editor.map.get("excel")).toEqual({ type: "local", command: ["buff-office", "excel"], codemode: false })
  })

  test("a switched-off skill takes its server away; switching it on brings it back", () => {
    const editor = servers()
    BuffOffice.place(editor, (app) => app === "excel")
    expect(editor.map.has("excel")).toBe(false)
    BuffOffice.place(editor, () => false)
    expect(editor.map.has("excel")).toBe(true)
  })

  // #1128: сервер стоит только у приложения, чей навык уже загружали в этой папке.
  test("an app nobody asked for gets no server; the built-in ones placed are named", () => {
    const editor = servers()
    const wanted = new Set(["word"])
    expect(BuffOffice.place(editor, (app) => !wanted.has(app))).toEqual(["word"])
    expect([...editor.map.keys()]).toEqual(["word"])
  })

  test("the person's own server with the same name wins", () => {
    const own: Mcp.ServerConfig = { type: "local", command: ["my-excel"] }
    const editor = servers({ excel: own })
    BuffOffice.place(editor, () => true)
    expect(editor.map.get("excel")).toBe(own)
  })

  test("the server command is the binary itself, or the runtime and entry when run from source", () => {
    expect(BuffOffice.selfCommand("/usr/local/bin/buff", "/ignored", () => true)).toEqual(["/usr/local/bin/buff"])
    expect(BuffOffice.selfCommand("/x/bun", "/repo/packages/cli/src/index.ts", () => true)).toEqual([
      "/x/bun",
      "--config=/repo/packages/cli/bunfig.toml",
      "/repo/packages/cli/src/index.ts",
    ])
    expect(BuffOffice.selfCommand("/x/node", "/repo/cli/src/index.js", () => false)).toEqual([
      "/x/node",
      "/repo/cli/src/index.js",
    ])
    expect(BuffOffice.spawnOf(["excel"]).environment).toEqual({ BUFF_OFFICE_APP: "excel" })
  })

  test("each app's skill is built in, named and described from its SKILL.md", () => {
    for (const app of Office.APPS) {
      const skill = BuffOffice.skillInfo(app)
      expect(String(skill.id)).toBe(app)
      expect(String(skill.path)).toBe(`/builtin/office/${app}/SKILL.md`)
      expect(skill.description ?? "").not.toBe("")
      expect(skill.content).not.toContain("description:")
    }
  })

  test("the skill list shows each app a summary for people, in their language", () => {
    for (const app of Office.APPS) {
      const text = BuffOffice.summary(app)
      expect(text).toBeDefined()
      expect(BuffI18n.t("ru", text ?? "")).not.toBe(text)
    }
    expect(BuffOffice.summary("report")).toBeUndefined()
  })
})

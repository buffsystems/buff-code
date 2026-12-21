// #1190: одна запись сервера, которую не удалось разобрать, не должна ронять весь список.
import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { BuffMcp } from "@opencode/schema/buff-mcp"
import { ownEntry } from "../../src/buff/mcp"

const encode = Schema.encodeUnknownSync(Schema.toCodecJson(Schema.Array(BuffMcp.Entry)))
const base = { scope: "user" as const, file: "/home/u/.config/buff/buffcode.jsonc", status: undefined, added: ["wiki"] }

describe("a server of a settings file as a row of the list", () => {
  test("a readable record carries its settings and its place among the added", () => {
    const entry = ownEntry({ ...base, name: "wiki", raw: { type: "remote", url: "https://w.example/mcp" } })
    expect(entry).toMatchObject({ name: "wiki", scope: "user", status: { status: "pending" }, added: 0 })
    expect(entry.config).toMatchObject({ type: "remote", url: "https://w.example/mcp" })
  })
  test("an unreadable record comes without settings, and the list still encodes", () => {
    const broken = ownEntry({ ...base, name: "tool", raw: { type: "local", command: ["npx", "x"], timeout: 5000 } })
    expect("config" in broken).toBe(false)
    const fine = ownEntry({ ...base, name: "wiki", raw: { type: "remote", url: "https://w.example/mcp" } })
    expect(() => JSON.stringify(encode([broken, fine]))).not.toThrow()
  })
})

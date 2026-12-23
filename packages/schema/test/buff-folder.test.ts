// #1235: a folder's name from a path of any machine.
import { describe, expect, test } from "bun:test"
import { BuffFolder } from "../src/buff-folder.js"

describe("BuffFolder", () => {
  test.each([
    ["C:\\NX for Claude\\work\\mcp-nx\\nxopen-mcp", "nxopen-mcp"],
    ["C:\\work\\shop\\", "shop"],
    ["C:/work/shop", "shop"],
    ["\\\\server\\share\\shop", "shop"],
    ["C:\\", "C:"],
    ["/home/user/shop", "shop"],
    ["/home/user/shop/", "shop"],
    ["/home/user/a\\b", "a\\b"],
    ["/", "/"],
  ])("%s is named %s", (directory, name) => {
    expect(BuffFolder.nameOf(directory)).toBe(name)
  })

  test("a path inside a Windows folder goes to clients through /; a Unix name keeps its backslash", () => {
    expect(BuffFolder.slashed("C:\\Users\\me", "work\\shop")).toBe("work/shop")
    expect(BuffFolder.slashed("/home/me", "a\\b/c")).toBe("a\\b/c")
  })
})

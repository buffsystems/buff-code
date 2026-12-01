import { describe, expect, test } from "bun:test"
import { wrapShellLine, wrapSpawn } from "../src/spawn-wrapper.js"

const JAIL = { BUFF_SPAWN_WRAPPER: "/usr/local/bin/buff-jail" }

describe("spawn wrapper (#1053)", () => {
  test("without a wrapper the command starts as it is", () => {
    expect(wrapSpawn("git", ["status"], {})).toEqual({ command: "git", args: ["status"] })
    expect(wrapShellLine("ls && id", true, {})).toBeUndefined()
  })

  test("with a wrapper the command and its arguments become the wrapper's arguments, untouched", () => {
    expect(wrapSpawn("bash", ["-lc", "echo 'a b' && id"], JAIL)).toEqual({
      command: "/usr/local/bin/buff-jail",
      args: ["bash", "-lc", "echo 'a b' && id"],
    })
  })

  test("a shell line runs whole inside the wrapper, not only its first word", () => {
    expect(wrapShellLine("ls && cat secret", true, JAIL)).toEqual({
      command: "/usr/local/bin/buff-jail",
      args: ["/bin/sh", "-c", "ls && cat secret"],
    })
    expect(wrapShellLine("ls", "/bin/bash", JAIL)?.args).toEqual(["/bin/bash", "-c", "ls"])
    expect(wrapShellLine("ls", false, JAIL)).toBeUndefined()
  })
})

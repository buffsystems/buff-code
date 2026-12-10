// Инструменты одного режима модель видит только в нём (#1125): вне режима они всё равно отказывают,
// а их описания шли в каждом запросе.
import { describe, expect, test } from "bun:test"
import { BuffChatPlugin } from "@opencode/schema/buff-chat-plugin"
import { BuffConnection } from "@opencode/schema/buff-connection"
import { BuffModeTools } from "@opencode/core/buff/mode-tools"

const setupOnly = [
  BuffConnection.TOOLS.save,
  BuffConnection.TOOLS.script,
  BuffConnection.TOOLS.remove,
  ...Object.values(BuffChatPlugin.TOOLS),
  "setup_form",
]
const anyMode = [
  BuffConnection.TOOLS.list,
  BuffConnection.TOOLS.test,
  BuffConnection.TOOLS.auth,
  BuffConnection.TOOLS.instructions,
]

describe("tools of one mode", () => {
  test("a chat outside Self-setup does not see its tools, and sees the way into it", () => {
    for (const agent of ["build", "plan", "explore", "anything-custom"]) {
      const hidden = BuffModeTools.hidden(agent)
      for (const tool of setupOnly) expect(hidden).toContain(tool)
      expect(hidden).not.toContain("session_open")
      for (const tool of anyMode) expect(hidden).not.toContain(tool)
    }
  })

  test("Self-setup sees its tools and not the way into itself", () => {
    const hidden = BuffModeTools.hidden("setup")
    for (const tool of [...setupOnly, ...anyMode]) expect(hidden).not.toContain(tool)
    expect(hidden).toContain("session_open")
  })

  test("plan approval is seen in Plan mode only", () => {
    expect(BuffModeTools.hidden("plan")).not.toContain("plan_exit")
    for (const agent of ["build", "setup", "explore"]) expect(BuffModeTools.hidden(agent)).toContain("plan_exit")
  })

  test("hides by a rule that denies the tool whole — the form the tool list skips", () => {
    expect(BuffModeTools.rules("setup")).toContainEqual({ action: "session_open", resource: "*", effect: "deny" })
  })
})

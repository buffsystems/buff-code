// Описание инструмента команд на Windows (#1135): модели правдиво — какая оболочка и какие программы есть.
import { describe, expect, test } from "bun:test"
import { WindowsToolsPrompt } from "@opencode/core/buff/windows-tools/prompt"

const OURS = { git: "D:\\t\\git-a", python: "D:\\t\\python-b", utils: "D:\\t\\utils-c" }

describe("описание команд на Windows", () => {
  test("не Windows (нет состояния набора) — ничего не добавляется", () => {
    expect(WindowsToolsPrompt.note("bash", undefined)).toBe("")
  })

  test("наш bash: POSIX-команды, пути вида /c/…, весь список программ и pip", () => {
    const text = WindowsToolsPrompt.note("bash", { found: {}, installed: OURS })
    expect(text).toContain("bash from Git for Windows")
    expect(text).toContain("/c/Users")
    expect(text).toContain("git, python, python3, jq, zip, unzip.")
    expect(text).toContain("python -m pip install")
    expect(text).not.toContain("{tools}")
  })

  test("пока bash не готов — PowerShell, и названы лишь готовые программы", () => {
    const text = WindowsToolsPrompt.note("powershell", { found: {}, installed: { utils: OURS.utils } })
    expect(text).toBe("Programs available to commands besides the shell's own: jq, zip.")
  })

  test("ничего нет — молчим", () => {
    expect(WindowsToolsPrompt.note("pwsh", { found: {}, installed: {} })).toBe("")
  })
})

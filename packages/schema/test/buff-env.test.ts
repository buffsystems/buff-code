import { describe, expect, test } from "bun:test"
import { BuffEnv } from "../src/buff-env.js"

// #510: переменные окружения под своими именами — BUFF_X вместо апстримной OPENCODE_X.
describe("переменные окружения Buff Code", () => {
  test("BUFF_X становится OPENCODE_X — ядро читает апстримные имена", () => {
    expect(BuffEnv.aliases({ BUFF_CONFIG_DIR: "/oc", BUFF_DISABLE_AUTOUPDATE: "1", PATH: "/bin" })).toEqual({
      OPENCODE_CONFIG_DIR: "/oc",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    })
  })

  test("свои переменные Buff Code не получают апстримных двойников", () => {
    expect(BuffEnv.aliases({ BUFF_RUNNER: "{}", BUFF_PROVIDER: "x", BUFF_CONNECTOR_URL: "u", BUFF_SSH_ASKPASS_PORT: "1" })).toEqual({})
  })

  test("заданы обе — побеждает своя (её и переносим поверх)", () => {
    expect(BuffEnv.aliases({ BUFF_CONFIG_DIR: "/new", OPENCODE_CONFIG_DIR: "/old" })).toEqual({ OPENCODE_CONFIG_DIR: "/new" })
  })
})

// #1176: то, что запускает человек или модель (команда, терминал, сервер MCP, сценарий рабочего
// дерева), апстримных имён не видит — ни двойников BUFF_X, ни служебных переменных самого Buff Code.
describe("окружение запускаемых процессов", () => {
  const env = {
    PATH: "/bin",
    BUFF_CONFIG_DIR: "/cfg",
    OPENCODE_CONFIG_DIR: "/cfg",
    OPENCODE_CLIENT: "desktop",
    OPENCODE_PTY_RUNTIME_DIR: "/run",
    OPENCODEX: "чужая",
  }

  test("OPENCODE_* не доходят, остальное — как было", () => {
    expect(BuffEnv.child(env)).toEqual({ PATH: "/bin", BUFF_CONFIG_DIR: "/cfg", OPENCODEX: "чужая" })
  })

  test("исходное окружение не меняется", () => {
    BuffEnv.child(env)
    expect(env.OPENCODE_CLIENT).toBe("desktop")
  })

  test("в Windows имена переменных регистр не различают", () => {
    expect(BuffEnv.child({ Path: "C:\\bin", OpenCode_Client: "desktop" })).toEqual({ Path: "C:\\bin" })
  })

  test("для запуска поверх окружения хоста те же имена гасятся пустым значением", () => {
    expect(BuffEnv.unset(env)).toEqual({
      OPENCODE_CONFIG_DIR: undefined,
      OPENCODE_CLIENT: undefined,
      OPENCODE_PTY_RUNTIME_DIR: undefined,
    })
    expect(Object.keys(BuffEnv.unset(env))).toHaveLength(3)
  })
})

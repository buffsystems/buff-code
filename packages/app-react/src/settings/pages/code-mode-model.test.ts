import { expect, test } from "bun:test"
import type { ConfigEntry } from "@opencode/client/promise"
import { codeModeOnly } from "./code-mode-model"

const document = (info: object): ConfigEntry => ({ type: "document", info }) as ConfigEntry

test("off until a global document switches it on; the last global document wins", () => {
  expect(codeModeOnly([])).toBe(false)
  expect(codeModeOnly([document({ experimental: { subagent_depth: 2 } })])).toBe(false)
  expect(codeModeOnly([document({ experimental: { code_mode_only: true } })])).toBe(true)
  expect(
    codeModeOnly([document({ experimental: { code_mode_only: true } }), document({ experimental: { code_mode_only: false } })]),
  ).toBe(false)
})

test("a project's own config does not show as the global switch", () => {
  const project = [{ type: "directory", path: "/p" } as ConfigEntry, document({ experimental: { code_mode_only: true } })]
  expect(codeModeOnly(project)).toBe(false)
})

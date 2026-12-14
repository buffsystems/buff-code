// Импорт переписок в консоли (#973): шаги диалогов без терминала.
import { expect, test } from "bun:test"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import type { BuffChatImport } from "@opencode/schema/buff-chat-import"
import { importFlow, resolvePath, type ImportUi } from "../../src/feature-plugins/buff/import-flow"

const t = BuffI18n.english

function script(...answers: unknown[]) {
  const shown: { kind: string; title: string; message?: string }[] = []
  const ui: ImportUi = {
    async select(dialog) {
      shown.push({ kind: "select", title: dialog.title })
      return answers.shift() as never
    },
    async prompt(dialog) {
      shown.push({ kind: "prompt", title: dialog.title })
      return answers.shift() as string | undefined
    },
    async alert(dialog) {
      shown.push({ kind: "alert", title: dialog.title, message: dialog.message })
    },
    async confirm(dialog) {
      shown.push({ kind: "confirm", title: dialog.title })
      return answers.shift() as boolean
    },
  }
  return { ui, shown }
}

const rec = (over: Partial<BuffChatImport.Import> = {}): BuffChatImport.Import => ({
  id: "i1",
  source: "chatgpt",
  file: "export.zip",
  state: "done",
  started: 0,
  total: 3,
  passed: 3,
  imported: 3,
  skipped: 0,
  personal: 3,
  projects: [],
  memory: 1,
  missing: { pictures: 0, files: 0 },
  ...over,
})
const input = (imports: BuffChatImport.Import[] = []) => ({
  imports,
  prompt: async () => "PROMPT",
  cwd: "/work",
  when: () => "today",
})

test("an archive by path: ~ is the home, a relative path — from the console's folder", async () => {
  expect(await importFlow(script("start", "~/Downloads/a.zip").ui, input(), t)).toEqual({
    type: "start",
    path: resolvePath("~/Downloads/a.zip", "/work"),
  })
  expect(resolvePath("a.zip", "/work", "/home/u")).toBe("/work/a.zip")
  expect(resolvePath("'~/x y.zip'", "/work", "/home/u")).toBe("/home/u/x y.zip")
  expect(await importFlow(script("start", " ").ui, input(), t)).toBeUndefined()
})

test("how to get the export: the service's steps, numbered", async () => {
  const { ui, shown } = script("guide", "claude")
  expect(await importFlow(ui, input(), t)).toBeUndefined()
  expect(shown.at(-1)?.message?.startsWith("1. claude.ai in a browser")).toBe(true)
})

test("an import is removed after a confirmation; a running one is not offered for removal", async () => {
  expect(await importFlow(script("list", "i1", true).ui, input([rec()]), t)).toEqual({ type: "remove", id: "i1" })
  expect(await importFlow(script("list", "i1", false).ui, input([rec()]), t)).toBeUndefined()
  const running = script("list", "i1")
  expect(await importFlow(running.ui, input([rec({ state: "running" })]), t)).toBeUndefined()
  expect(running.shown.some((s) => s.kind === "confirm")).toBe(false)
})

test("memory: the prompt is shown, the pasted answer is returned", async () => {
  const { ui, shown } = script("memory", "- Lives in Kazan")
  expect(await importFlow(ui, input(), t)).toEqual({ type: "memory", text: "- Lives in Kazan" })
  expect(shown.find((s) => s.kind === "alert")?.message).toContain("PROMPT")
})

test("Claude Code and Codex: the same offer as at the first start (#1138)", async () => {
  expect(await importFlow(script("harness").ui, input(), t)).toEqual({ type: "harness" })
})

import { expect, test } from "bun:test"
import type { BuffAutomation } from "@opencode/schema/buff-automation"
import { deniedWords, runHead } from "./run-head-model"

const run = (id: string, patch: Partial<BuffAutomation.Run> = {}): BuffAutomation.Run => ({
  id,
  automation: "auto",
  due: 0,
  started: 0,
  status: "succeeded",
  source: "schedule",
  session: `ses_${id}`,
  ...patch,
})

// #1100: шапка чата запуска — соседние запуски по истории (новые сверху), пропуски без чата не в счёт.
test("the runs before and after, skipping the ones with no chat", () => {
  const history = [
    run("3", { started: 30 }),
    run("s", { session: undefined, status: "skipped" }),
    run("2", { started: 20, denied: [{ action: "shell", resources: ["rm x"] }] }),
    run("1"),
  ]
  expect(runHead(history, "ses_2")).toEqual({
    started: 20,
    previous: "ses_1",
    next: "ses_3",
    denied: [{ action: "shell", resources: ["rm x"] }],
  })
  expect(runHead(history, "ses_3")).toEqual({ started: 30, previous: "ses_2", denied: [] })
  expect(runHead(history, "ses_none")).toBeUndefined()
})

test("a refused request in words; an unknown tool by its name", () => {
  const t = (text: string) => (text === "Command" ? "Команда" : text)
  expect(deniedWords({ action: "shell", resources: ["rm -rf build"] }, t)).toBe("Команда: rm -rf build")
  expect(deniedWords({ action: "webfetch", resources: ["*"] }, t)).toBe("webfetch")
})

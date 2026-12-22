// #1226: задания называют чат, чья фоновая работа изменилась, — клиент узнаёт о ней и посреди хода.
import { expect, test } from "bun:test"
import { BackgroundChanges } from "../../src/buff/background-changes"

test("the chat whose background work changed is told: a command's own, an agent's parent", async () => {
  const told: string[] = []
  const off = BackgroundChanges.subscribe((session) => told.push(session))
  BackgroundChanges.tell({ kind: "shell", sessionID: "ses_a", shellID: "sh_1", command: "make" } as never)
  BackgroundChanges.tell({
    kind: "subagent",
    parentSessionID: "ses_b",
    childSessionID: "ses_c",
    agent: "g",
    description: "",
  } as never)
  await new Promise((resolve) => setTimeout(resolve, 5))
  off()
  expect(told).toEqual(["ses_a", "ses_b"])
})

import { expect, test } from "bun:test"
import { filterCounts, matchesFilter } from "./filter"

// #1031: страница чатов проекта — «Все», «Работают», «Нужно действие», «Архив» со счётчиками.
test("a project's chats by filter: running, needing the person, archived, all", () => {
  const kinds = new Map([
    ["ses_run", "running"],
    ["ses_perm", "permission"],
    ["ses_ask", "question"],
    ["ses_done", "done"],
  ] as const)
  const kindOf = (id: string) => kinds.get(id as never)
  expect(["ses_run", "ses_perm", "ses_ask", "ses_done"].filter((id) => matchesFilter("running", kindOf(id)))).toEqual([
    "ses_run",
  ])
  expect(["ses_run", "ses_perm", "ses_ask", "ses_done"].filter((id) => matchesFilter("action", kindOf(id)))).toEqual([
    "ses_perm",
    "ses_ask",
  ])
  expect(matchesFilter("all", undefined)).toBe(true)
  expect(filterCounts(["ses_run", "ses_perm", "ses_ask", "ses_done"], kindOf, 3)).toEqual({
    all: 4,
    running: 1,
    action: 2,
    archive: 3,
  })
})

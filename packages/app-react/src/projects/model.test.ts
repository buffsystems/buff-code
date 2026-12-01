import { expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import { projectCards } from "./model"

const session = (id: string, updated: number, patch: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  projectID: "prj_a",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: updated, updated },
  title: id,
  location: { directory: "/w/a" },
  ...patch,
})

// #1031: карточка проекта — сколько чатов, сколько идут сейчас, когда было последнее изменение; чат
// проекта находится по папке или по id проекта движка; «Без проекта» — чаты домашней папки машины.
test("cards count each project's chats, the running ones and the last change; home is its own card", () => {
  const cards = projectCards({
    projects: [
      { worktree: "/w/link", expanded: true, id: "prj_a", name: "A" },
      { worktree: "/w/b", expanded: false, id: "prj_b" },
    ],
    home: { id: "prj_home", directory: "/home/me" },
    sessions: [
      session("ses_1", 5, { location: { directory: "/w/a" } }),
      session("ses_2", 9, { location: { directory: "/w/link" } }),
      session("ses_3", 7, { projectID: "prj_home", location: { directory: "/home/me" } }),
    ],
    running: new Set(["ses_2"]),
    order: "activity",
  })
  expect(cards.map((card) => [card.key, card.chats, card.running, card.updated])).toEqual([
    ["/w/link", 2, 1, 9],
    ["home", 1, 0, 7],
    ["/w/b", 0, 0, undefined],
  ])
})

test("by name: alphabetical, home last", () => {
  const cards = projectCards({
    projects: [
      { worktree: "/w/zeta", expanded: true },
      { worktree: "/w/alpha", expanded: true, name: "Alpha" },
    ],
    home: { id: "prj_home", directory: "/home/me" },
    sessions: [],
    running: new Set(),
    order: "name",
  })
  expect(cards.map((card) => card.key)).toEqual(["/w/alpha", "/w/zeta", "home"])
})

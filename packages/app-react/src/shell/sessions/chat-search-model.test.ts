// #1032: what the window hands the one chat search — its chats with their project's name, the
// projects by their folder, and the engine's matches inside messages.
import { expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import type { HomeProject } from "../../home/model"
import { searchChats, searchHits, searchProjects } from "./chat-search-model"
import { sessionRows } from "./rows"

const session = (id: string, patch: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  projectID: "prj_shop",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 5 },
  title: id,
  location: { directory: "/work/shop" },
  ...patch,
})
const projects: HomeProject[] = [
  { worktree: "/work/shop", expanded: false, id: "prj_shop", name: "Shop" },
  { worktree: "/work/shop/site", expanded: false, id: "prj_site" },
]

test("a project goes by its folder and its shown name", () => {
  expect(searchProjects(projects)).toEqual([
    { id: "/work/shop", name: "Shop" },
    { id: "/work/shop/site", name: "site" },
  ])
})

test("a chat names its project — by the engine's id, else by the folder it runs in; none outside projects", () => {
  const rows = sessionRows(
    [
      session("ses_a"),
      session("ses_b", { projectID: "prj_other", location: { directory: "/work/shop/site/src" } }),
      session("ses_c", { projectID: "home", location: { directory: "/home/user" } }),
    ],
    (item) => item.title ?? "",
  )
  expect(searchChats(rows, projects)).toEqual([
    { id: "ses_a", title: "ses_a", updated: 5, projectId: "/work/shop", project: "Shop" },
    { id: "ses_b", title: "ses_b", updated: 5, projectId: "/work/shop/site", project: "site" },
    { id: "ses_c", title: "ses_c", updated: 5, projectId: null },
  ])
})

test("a chat is found with its own icon", () => {
  const icon = { type: "emoji", emoji: "🚀" } as const
  const rows = sessionRows([session("ses_a"), session("ses_b")], (item) => item.title ?? "")
  expect(searchChats(rows, projects, { ses_b: icon }).map((chat) => chat.icon)).toEqual([undefined, icon])
})

test("a match inside a message keeps the engine's fragment and names the chat's project", () => {
  expect(
    searchHits(
      [
        {
          sessionID: "ses_a",
          title: "Menu",
          directory: "/work/shop",
          messageID: "msg_1",
          role: "assistant",
          time: 9,
          fragment: { before: "the ", match: "menu", after: " is ready" },
          more: 2,
        },
        {
          sessionID: "ses_c",
          messageID: "msg_2",
          role: "user",
          time: 3,
          fragment: { before: "", match: "menu", after: "" },
          more: 0,
        },
      ],
      projects,
    ),
  ).toEqual([
    {
      chat: "ses_a",
      message: "msg_1",
      title: "Menu",
      projectId: "/work/shop",
      project: "Shop",
      role: "assistant",
      time: 9,
      before: "the ",
      match: "menu",
      after: " is ready",
      more: 2,
    },
    {
      chat: "ses_c",
      message: "msg_2",
      title: "",
      projectId: null,
      role: "user",
      time: 3,
      before: "",
      match: "menu",
      after: "",
      more: 0,
    },
  ])
})

// #1144: что служба шлёт телефонам о списке чатов — строку чата после событий, меняющих её.
import { describe, expect, test } from "bun:test"
import type { ChatPush } from "../../src/buff/mobile/chat-row"
import { chatsPusher } from "../../src/buff/mobile/chats-push"

const row = (id: string, title = id): ChatPush => ({
  type: "chat",
  chat: { id, title, project: "p1", projectID: "p1", created: 1, updated: 2, origin: "window", running: false, pinned: false },
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

function rig(answer: (session: string) => ChatPush | null, project: (id: string) => ChatPush | null = () => null) {
  const built: Array<[string, boolean]> = []
  const sent: ChatPush[] = []
  const pusher = chatsPusher({
    build: async (session, withProject) => {
      built.push([session, withProject])
      return answer(session)
    },
    project: async (id) => project(id),
    send: (push) => sent.push(push),
    delayMs: 5,
  })
  return { built, sent, pusher }
}

describe("chats pushed to phones (#1144)", () => {
  test("a burst of a chat's events is one row; a new chat's row carries its project", async () => {
    const { built, sent, pusher } = rig((session) => row(session))
    pusher.event("session.created", "s1")
    pusher.event("session.renamed", "s1")
    pusher.event("session.execution.started", "s1")
    await settle()
    expect(built).toEqual([["s1", true]])
    expect(sent).toEqual([row("s1")])
  })

  test("events that do not change the row are not told", async () => {
    const { built, pusher } = rig((session) => row(session))
    pusher.event("session.text.delta", "s1")
    pusher.event("session.usage.updated", "s1")
    await settle()
    expect(built).toEqual([])
  })

  test("background work the person stopped starts no turn, yet its mark tells the row (#1215)", async () => {
    const { built, pusher } = rig((session) => row(session))
    pusher.event("session.inbox.enqueued", "s1")
    await settle()
    expect(built).toEqual([["s1", false]])
  })

  test("a background task that starts or ends in the middle of a turn tells the row (#1226)", async () => {
    const { built, pusher } = rig((session) => row(session))
    pusher.event("rpc.buff.background.changed", "s1")
    await settle()
    expect(built).toEqual([["s1", false]])
  })

  test("the same row is not sent twice; a changed one and a gone one are", async () => {
    const answers = [row("s1"), row("s1"), row("s1", "Renamed"), { type: "gone", id: "s1" } as const]
    const { sent, pusher } = rig(() => answers.shift()!)
    for (const type of [
      "session.execution.started",
      "session.execution.succeeded",
      "session.renamed",
      "session.deleted",
    ]) {
      pusher.event(type, "s1")
      await settle()
    }
    expect(sent).toEqual([row("s1"), row("s1", "Renamed"), { type: "gone", id: "s1" }])
  })

  test("a chat put into the archive and taken back is told (#1219)", async () => {
    const answers = [{ type: "gone", id: "s1" } as const, row("s1")]
    const { sent, pusher } = rig(() => answers.shift()!)
    for (const _ of [1, 2]) {
      pusher.event("rpc.buff.session-marks.archived", "s1")
      await settle()
    }
    expect(sent).toEqual([{ type: "gone", id: "s1" }, row("s1")])
  })

  test("a pinned chat or one with another icon is told (#1241)", async () => {
    const { sent, pusher } = rig(() => row("s1"))
    pusher.event("rpc.buff.session-marks.marked", "s1")
    await settle()
    expect(sent).toEqual([row("s1")])
  })

  test("a helper's event and its chat's own event fold into the chat's one row", async () => {
    const { sent, pusher } = rig(() => row("s1"))
    pusher.event("permission.asked", "helper")
    pusher.event("session.execution.started", "s1")
    await settle()
    expect(sent).toEqual([row("s1")])
  })

  test("a renamed project is told once per change, apart from its chats' rows (#1235)", async () => {
    const line = (name: string, updated: number): ChatPush => ({
      type: "project",
      project: { id: "p1", name, directory: "/w/shop", updated, sessions: 1 },
    })
    const answers = [line("Shop", 1), line("Shop", 1), line("Store", 2)]
    const { sent, pusher } = rig(row, () => answers.shift()!)
    pusher.projectChanged("p1")
    pusher.projectChanged("p1")
    pusher.event("session.renamed", "s1")
    await settle()
    pusher.projectChanged("p1")
    await settle()
    pusher.projectChanged("p1")
    await settle()
    expect(sent).toEqual([line("Shop", 1), row("s1"), line("Store", 2)])
  })

  test("nobody to tell — nothing sent and nothing remembered", async () => {
    const answers = [null, row("s1")]
    const { sent, pusher } = rig(() => answers.shift()!)
    pusher.event("session.renamed", "s1")
    await settle()
    pusher.event("session.renamed", "s1")
    await settle()
    expect(sent).toEqual([row("s1")])
  })
})

// #1032: поиск по тексту переписки страницами — на настоящей базе. Чаты идут от свежего
// совпадения к давнему, страница не больше просимого, следующая продолжает с курсора.
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Database } from "@opencode/core/database/database"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionMessageTable, SessionTable } from "@opencode/core/session/sql"
import { BuffSearchPlugin } from "../../src/buff/search"
import { testEffect } from "../lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node]), []))

const seed = (
  chats: { id: string; title: string; parent?: string; messages: [number, "user" | "assistant", string][] }[],
) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
    for (const chat of chats) {
      yield* db
        .insert(SessionTable)
        .values({
          id: Session.ID.make(chat.id),
          project_id: Project.ID.global,
          ...(chat.parent ? { parent_id: Session.ID.make(chat.parent) } : {}),
          slug: chat.id,
          directory: "/project",
          title: chat.title,
          version: "test",
        })
        .run()
      yield* db
        .insert(SessionMessageTable)
        .values(
          chat.messages.map(([time, type, text], seq) => ({
            id: SessionMessage.ID.make(`msg_${chat.id}_${seq}`),
            session_id: Session.ID.make(chat.id),
            type,
            seq,
            time_created: time,
            time_updated: time,
            data: (type === "user" ? { text } : { content: [{ type: "text", text }] }) as never,
          })),
        )
        .run()
    }
  })

describe("поиск страницами (#1032)", () => {
  it.effect("чаты от свежего совпадения к давнему; страница и её продолжение", () =>
    Effect.gen(function* () {
      yield* seed([
        {
          id: "ses_a",
          title: "Кафе",
          messages: [
            [10, "user", "составь меню"],
            [40, "assistant", "Меню готово"],
          ],
        },
        {
          id: "ses_b",
          title: "Поездка",
          messages: [
            [30, "user", "ужин с меню"],
            [31, "user", "без этого слова"],
          ],
        },
        { id: "ses_c", title: "Расходы", messages: [[20, "assistant", "печать меню — 300"]] },
        { id: "ses_d", title: "Другое", messages: [[50, "user", "совсем про другое"]] },
        // Переписка субагента — часть работы, а не разговор.
        { id: "ses_e", title: "Субагент", parent: "ses_a", messages: [[60, "user", "меню для субагента"]] },
      ])
      const first = yield* BuffSearchPlugin.page({ query: "меню", limit: 2 })
      expect(first.results.map((r) => [r.sessionID, r.messageID, r.time, r.more])).toEqual([
        ["ses_a", "msg_ses_a_1", 40, 1],
        ["ses_b", "msg_ses_b_0", 30, 0],
      ])
      expect(first.results[0]).toMatchObject({
        title: "Кафе",
        directory: "/project",
        role: "assistant",
        fragment: { before: "", match: "Меню", after: " готово" },
      })
      expect(first.next).not.toBeNull()
      const second = yield* BuffSearchPlugin.page({ query: "меню", limit: 2, after: first.next! })
      expect(second.results.map((r) => r.sessionID)).toEqual(["ses_c"])
      expect(second.next).toBeNull()
    }),
  )

  it.effect("слово в служебном поле сообщения — не находка; за ним идут настоящие", () =>
    Effect.gen(function* () {
      yield* seed([
        // «content» есть в записи каждого ответа, но не в его тексте.
        {
          id: "ses_x",
          title: "Шум",
          messages: [
            [90, "assistant", "ничего такого"],
            [91, "assistant", "и тут"],
          ],
        },
        { id: "ses_y", title: "Суть", messages: [[5, "user", "what is the content of the file"]] },
      ])
      const found = yield* BuffSearchPlugin.page({ query: "content", limit: 1 })
      expect(found.results.map((r) => r.sessionID)).toEqual(["ses_y"])
      expect(found.next).toBeNull()
    }),
  )

  it.effect("в чате с сотней совпадений читается только свежая часть, остальные посчитаны", () =>
    Effect.gen(function* () {
      yield* seed([
        {
          id: "ses_big",
          title: "Много",
          messages: Array.from(
            { length: 100 },
            (_, i) => [i + 1, "user", `меню номер ${i}`] as [number, "user", string],
          ),
        },
      ])
      const found = yield* BuffSearchPlugin.page({ query: "меню" })
      expect(found.results.map((r) => [r.messageID, r.more])).toEqual([["msg_ses_big_99", 99]])
    }),
  )
})

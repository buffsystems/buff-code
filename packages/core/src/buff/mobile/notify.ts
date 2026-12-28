// Buff (#636): что машина сообщает телефонам, пока приложение закрыто, — агент ждёт разрешения,
// задал вопрос, ход завершился или упал. Коротко: что случилось, в какой сессии, и ссылка на её
// экран (buff://<машина>/session/<сессия>?project=<проект>). Запечатывает и шлёт агент (через push шлюза).

import type { PushMessage } from "@buff/mobile-protocol"
import { BuffLocale } from "../locale.js"

export type NoticeKind = "permission" | "question" | "done" | "failed" | "goal-reached" | "goal-paused"

/** Событие шины — в вид уведомления; остальные события телефону не сообщаются. */
export function noticeKindOf(type: string): NoticeKind | null {
  if (type === "permission.asked") return "permission"
  if (type === "form.created") return "question"
  if (type === "session.execution.succeeded") return "done"
  if (type === "session.execution.failed") return "failed"
  return null
}

const TITLE: Record<NoticeKind, string> = {
  permission: "The agent waits for a permission",
  question: "The agent asked a question",
  done: "The turn is done",
  failed: "The chat failed",
  "goal-reached": "The goal is reached",
  "goal-paused": "The goal is paused",
}

// Типы — те же, что у кабинета (bc_*): телефон по ним рисует значок и группу.
const TYPE: Record<NoticeKind, string> = {
  permission: "bc_permission",
  question: "bc_question",
  done: "bc_turn_complete",
  failed: "bc_error",
  "goal-reached": "bc_turn_complete",
  "goal-paused": "bc_error",
}

/** A goal at work: its turns follow one another until it is reached or stopped. */
const WORKING = new Set(["active", "checking"])

/**
 * Which chat a notice speaks of, or none (#1005): the phone hears when the person is needed or
 * the work is over. A helper's (subagent's) end is its caller's business, not the person's; its
 * question or permission is answered in the chat (`root`) at the top of its callers (#1304). A turn of a goal still at work
 * is one of its iterations — the goal itself tells when it is reached or stopped.
 */
export function noticeTarget(
  kind: NoticeKind,
  session: { id: string; root?: string },
  goal: string | undefined,
): string | null {
  if (session.root) return kind === "permission" || kind === "question" ? session.root : null
  if ((kind === "done" || kind === "failed") && goal !== undefined && WORKING.has(goal)) return null
  return session.id
}

/** A goal that stopped working: reached, or paused (by a failed turn or the person). */
export function goalNoticeOf(before: string | undefined, after: string | undefined): NoticeKind | null {
  if (before === undefined || !WORKING.has(before)) return null
  if (after === "complete") return "goal-reached"
  if (after === "paused") return "goal-paused"
  return null
}

export function machineNotice(
  kind: NoticeKind,
  session: { id: string; title: string; project: string },
  machine: { id: string; name: string },
  now: number,
): PushMessage {
  return {
    title: BuffLocale.t(TITLE[kind]),
    body: `${session.title || BuffLocale.t("Chat")} · ${machine.name}`.slice(0, 600),
    link: `buff://${machine.id}/session/${encodeURIComponent(session.id)}${session.project ? `?project=${encodeURIComponent(session.project)}` : ""}`,
    at: now,
    type: TYPE[kind],
  }
}

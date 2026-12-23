// Списки чатов на телефоне живые (#1144): событие шины, меняющее строку чата, — строка уходит
// сопряжённым телефонам данными. Частые события одного чата сливаются в одну строку за `delayMs`;
// строку, которую телефоны уже получили такой же, служба второй раз не шлёт.
import type { ChatPush } from "./chat-row.js"

/** События, после которых строка чата в списке может стать другой. */
const CHANGES_ROW = new Set([
  "session.created",
  "session.forked",
  "session.moved",
  "session.renamed",
  "session.updated",
  "session.deleted",
  "session.agent.selected",
  "session.inbox.delivered",
  // Остановленная человеком фоновая работа хода не начинает — только ложится отметкой (#1215).
  "session.inbox.enqueued",
  // #1226: фоновая задача началась или кончилась посреди хода.
  "rpc.buff.background.changed",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  // #1233: чат просмотрели на любом клиенте, или Claude Code ответил в диалоге, за которым чат идёт.
  "session.viewed",
  "session.answered",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
  // #1219: чат убрали в архив или вернули — в окне, консоли или на другом телефоне.
  "rpc.buff.session-marks.archived",
  // #1241: чат закрепили, открепили или сменили ему значок.
  "rpc.buff.session-marks.marked",
])

/** Чат мог прийти в проект, которого телефон ещё не знает: строка несёт и проект. */
const NEW_PLACE = new Set(["session.created", "session.forked", "session.moved"])

export const changesRow = (type: string): boolean => CHANGES_ROW.has(type)

/** Проект в одном счёте с чатами: их id не пересекаются. */
const projectKey = (id: string) => `project ${id}`

export function chatsPusher(input: {
  /** null — сказать некому (ни одного телефона на связи): строка не строится и не запоминается. */
  build: (session: string, withProject: boolean) => Promise<ChatPush | null>
  /** Изменившийся проект (#1235); null — как у `build` или его нет в списке. */
  project: (id: string) => Promise<ChatPush | null>
  send: (push: ChatPush) => void
  delayMs: number
  onError?: (key: string, err: unknown) => void
}) {
  const waiting = new Map<string, () => Promise<ChatPush | null>>()
  /** Чаты, чья следующая строка несёт и проект. */
  const moved = new Set<string>()
  const sent = new Map<string, string>()
  const flush = async (key: string) => {
    const build = waiting.get(key)
    waiting.delete(key)
    const push = await build?.()
    if (!push) return
    const id = push.type === "chat" ? push.chat.id : push.type === "project" ? projectKey(push.project.id) : push.id
    const told = JSON.stringify(push)
    if (sent.get(id) === told) return
    sent.set(id, told)
    input.send(push)
  }
  const later = (key: string, build: () => Promise<ChatPush | null>) => {
    if (waiting.has(key)) return
    waiting.set(key, build)
    setTimeout(() => void flush(key).catch((err: unknown) => input.onError?.(key, err)), input.delayMs)
  }
  return {
    /** Событие шины о сессии: строка её чата уйдёт после паузы, если событие меняет строку. */
    event(type: string, session: string): void {
      if (!changesRow(type)) return
      if (NEW_PLACE.has(type)) moved.add(session)
      later(session, () => input.build(session, moved.delete(session)))
    },
    /** Проект изменился (#1235): имя, цвет или пояснение — откуда бы их ни поменяли. */
    projectChanged(id: string): void {
      later(projectKey(id), () => input.project(id))
    },
  }
}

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
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
  // #1219: чат убрали в архив или вернули — в окне, консоли или на другом телефоне.
  "rpc.buff.session-marks.archived",
])

/** Чат мог прийти в проект, которого телефон ещё не знает: строка несёт и проект. */
const NEW_PLACE = new Set(["session.created", "session.forked", "session.moved"])

export const changesRow = (type: string): boolean => CHANGES_ROW.has(type)

export function chatsPusher(input: {
  /** null — сказать некому (ни одного телефона на связи): строка не строится и не запоминается. */
  build: (session: string, withProject: boolean) => Promise<ChatPush | null>
  send: (push: ChatPush) => void
  delayMs: number
  onError?: (session: string, err: unknown) => void
}) {
  const waiting = new Map<string, { withProject: boolean }>()
  const sent = new Map<string, string>()
  const flush = async (session: string) => {
    const asked = waiting.get(session)
    waiting.delete(session)
    if (!asked) return
    const push = await input.build(session, asked.withProject)
    if (!push) return
    const id = push.type === "chat" ? push.chat.id : push.id
    const told = JSON.stringify(push)
    if (sent.get(id) === told) return
    sent.set(id, told)
    input.send(push)
  }
  return {
    /** Событие шины о сессии: строка её чата уйдёт после паузы, если событие меняет строку. */
    event(type: string, session: string): void {
      if (!changesRow(type)) return
      const was = waiting.get(session)
      waiting.set(session, { withProject: !!was?.withProject || NEW_PLACE.has(type) })
      if (was) return
      setTimeout(() => void flush(session).catch((err: unknown) => input.onError?.(session, err)), input.delayMs)
    },
  }
}

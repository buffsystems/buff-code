// Buff (#1237): что консоль показывает о передаче чатов — строки списков без интерфейса.
import type { BuffImprove } from "@opencode/schema/buff-improve"
import { currentLocale } from "./locale-state"
import { n, t } from "./locale"

export type ImproveNode =
  | { key: string; kind: "all" | "project"; title: string; chats: readonly BuffImprove.Chat[] }
  | { key: string; kind: "chat"; title: string; chats: readonly [BuffImprove.Chat] }

export const ALL = "all"
const projectKey = (project: string | null) => `project:${project ?? ""}`
const chatKey = (id: string) => `chat:${id}`

const named = (title: string) => title.trim() || t("Untitled")

/** Чаты по проектам в том порядке, в каком пришли; вне проектов — последними. */
export function groupsOf(chats: readonly BuffImprove.Chat[]) {
  const names = [...new Set(chats.map((chat) => chat.project))].toSorted(
    (a, b) => Number(a === null) - Number(b === null),
  )
  return names.map((project) => ({
    key: projectKey(project),
    title: project ?? t("Outside projects"),
    chats: chats.filter((chat) => chat.project === project),
  }))
}

/** Строки списка: «Все чаты», проекты и чаты раскрытых. */
export function nodesOf(chats: readonly BuffImprove.Chat[], open: ReadonlySet<string>): ImproveNode[] {
  if (!chats.length) return []
  return [
    { key: ALL, kind: "all", title: t("All chats"), chats },
    ...groupsOf(chats).flatMap((group): ImproveNode[] => [
      { key: group.key, kind: "project", title: group.title, chats: group.chats },
      ...(open.has(group.key)
        ? group.chats.map(
            (chat): ImproveNode => ({ key: chatKey(chat.id), kind: "chat", title: named(chat.title), chats: [chat] }),
          )
        : []),
    ]),
  ]
}

export function tickOf(chats: readonly BuffImprove.Chat[], picked: ReadonlySet<string>): "all" | "some" | "none" {
  const count = chats.filter((chat) => picked.has(chat.id)).length
  if (count === 0) return "none"
  return count === chats.length ? "all" : "some"
}

/** Отметить всё под строкой; было отмечено всё — снять. */
export function toggled(chats: readonly BuffImprove.Chat[], picked: ReadonlySet<string>): Set<string> {
  const ids = new Set(chats.map((chat) => chat.id))
  return tickOf(chats, picked) === "all"
    ? new Set([...picked].filter((id) => !ids.has(id)))
    : new Set([...picked, ...ids])
}

export const amountOf = (chats: readonly BuffImprove.Chat[], picked: ReadonlySet<string>) =>
  tickOf(chats, picked) === "some"
    ? t("{picked} of {total}", { picked: chats.filter((chat) => picked.has(chat.id)).length, total: chats.length })
    : String(chats.length)

export const sendLabel = (count: number) => n(count, "Send {n} chat|Send {n} chats")

const format = (at: number, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(currentLocale(), options).format(at)

export const dayOf = (at: number) => format(at, { day: "numeric", month: "long" })

/** «завтра в 14:20» — когда следующая попытка. */
export function tryOf(at: number, now: number): string {
  const time = format(at, { hour: "numeric", minute: "2-digit" })
  const today = new Date(now)
  const midnight = (ahead: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + ahead).getTime()
  if (at < midnight(1)) return t("today at {time}", { time })
  if (at < midnight(2)) return t("tomorrow at {time}", { time })
  return t("{day} at {time}", { day: dayOf(at), time })
}

export function sentLine(chat: BuffImprove.Sent, now: number): string {
  if (chat.state === "sending" || chat.at === null) return chat.state === "sent" ? t("Sent") : t("Sending…")
  return chat.state === "sent"
    ? t("Sent {when}", { when: dayOf(chat.at) })
    : t("Not sent, next try {when}", { when: tryOf(chat.at, now) })
}

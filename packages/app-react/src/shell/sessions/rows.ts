// The sessions column's rows (#584): a session with its label and time, and — for Setup mode
// (#775/#860) — whether it is a setup session; BuffSessionMarks.sections gives those their own section.
// Recents (#922, #1031): every chat of the machine, whoever started it, dated by its last change; a
// finished turn's mark comes from the engine's session (its outcome and whether it was viewed).

const SINCE_KEY = "buff.recents.unread-since"

/** When this window first marked views (#1031): kept once, so later starts keep the same point. */
export function unreadSince(storage: Pick<Storage, "getItem" | "setItem"> | undefined, now: number): number {
  try {
    const kept = Number(storage?.getItem(SINCE_KEY))
    if (kept > 0) return kept
    storage?.setItem(SINCE_KEY, String(now))
  } catch {
    // Storage blocked: count from this start.
  }
  return now
}

import type { SessionInfo } from "@opencode/client/promise"
import { BuffAutomation } from "@opencode/schema/buff-automation"
import { BuffSetup } from "@opencode/schema/buff-setup"

export type Row = {
  id: string
  title: string
  updated: number
  setup: boolean
  session: SessionInfo
  /** A run of an automation (#1100): the list folds the runs into one row. */
  run?: BuffAutomation.RunMark
}

/** #1231: when the chat's last message came; the one being written now counts as just come. */
export const lastMoment = (session: SessionInfo, working: ReadonlySet<string>, now: number): number => {
  const updated = session.time.updated ?? session.time.created
  return working.has(session.id) ? Math.max(updated, now) : updated
}

export function sessionRows(
  sessions: readonly SessionInfo[],
  label: (session: SessionInfo) => string,
  working: ReadonlySet<string> = new Set(),
  now = Date.now(),
): Row[] {
  return sessions.map((session) => ({
    id: session.id,
    title: label(session),
    updated: lastMoment(session, working, now),
    setup: BuffSetup.isSetup(session),
    session,
    ...runOf(session),
  }))
}

/** A finished turn's state: unread until viewed (never the chat on screen), else its outcome. Only a
 *  turn ended after `since` can be unread: the window began marking views with #1031, so older turns
 *  were never marked and would all light up. */
export function finished(session: SessionInfo, current: boolean, since: number) {
  const idle = unviewed(session)
  return {
    unread: !current && idle !== undefined && idle > since,
    failed: session.outcome === "failed",
    stopped: session.outcome === "interrupted",
    done: session.outcome === "succeeded",
  }
}

/** The end of the last turn when nobody has viewed it since — the mark to send; else undefined. */
export function unviewed(session: SessionInfo): number | undefined {
  const idle = session.time.idle
  return idle !== undefined && (session.time.viewed ?? 0) < idle ? idle : undefined
}

/** Its last turn was viewed, here or on another device (#1233). An engine without `idle` cannot tell. */
export function seen(session: SessionInfo): boolean {
  return session.time.idle !== undefined && unviewed(session) === undefined
}

/** When the last message came: the time today, the day this year, the full date before. */
export function lastMessageLabel(updated: number, now: number, locale: string): string {
  const date = new Date(updated)
  const today = new Date(now)
  if (date.toDateString() === today.toDateString())
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date)
  const year = date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" as const }
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...year }).format(date)
}

const runOf = (session: SessionInfo): { run?: BuffAutomation.RunMark } => {
  const run = BuffAutomation.runMark(session.metadata)
  return run ? { run } : {}
}

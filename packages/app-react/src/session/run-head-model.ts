// The head of an automation's run (#1100): from the automation's history (newest first), the run
// of this chat, the runs before and after it that have a chat, and what it was refused while
// nobody was there to answer. Pure.

import type { BuffAutomation } from "@opencode/schema/buff-automation"

export interface RunHead {
  started: number
  /** The chats of the runs before and after this one; absent — there is none that way. */
  previous?: string
  next?: string
  denied: readonly BuffAutomation.Denied[]
}

export function runHead(runs: readonly BuffAutomation.Run[], session: string): RunHead | undefined {
  const chats = runs.filter((run) => run.session)
  const at = chats.findIndex((run) => run.session === session)
  const run = chats[at]
  if (!run) return undefined
  const previous = chats[at + 1]?.session
  const next = chats[at - 1]?.session
  return {
    started: run.started,
    ...(previous ? { previous } : {}),
    ...(next ? { next } : {}),
    denied: run.denied ?? [],
  }
}

/** What a refused tool is, in the words the window's catalog translates. */
const ACTIONS: Record<string, string> = {
  shell: "Command",
  bash: "Command",
  edit: "File edit",
  read: "Read",
  external_directory: "Outside the project",
}

/** «Command: rm -rf build»; an unknown tool by its own name. */
export function deniedWords(denied: BuffAutomation.Denied, t: (text: string) => string): string {
  const known = ACTIONS[denied.action]
  const name = known ? t(known) : denied.action
  const what = denied.resources.filter((resource) => resource !== "*").join(", ")
  return what ? `${name}: ${what}` : name
}

// The Projects page (#1031, like Claude Code's): a card per project of the machine and one for the
// chats outside projects (the machine's home) — how many chats, how many run now, the last change.

import type { SessionInfo } from "@opencode/client/promise"
import { pathKey } from "@opencode/app/react-reuse/path-key"
import { displayName, homeProjectForSession, type HomeProject } from "../home/model"
import type { MachineHome } from "../home/machine-projects"
import { lastMoment } from "../shell/sessions/rows"

export type ProjectCard = {
  /** The project's folder, or `home` for the chats outside projects. */
  key: string
  project?: HomeProject
  name: string
  chats: number
  running: number
  updated?: number
}

export function projectCards(input: {
  projects: readonly HomeProject[]
  home?: MachineHome
  sessions: readonly SessionInfo[]
  running: ReadonlySet<string>
  /** The chats the AI answers in now (#1231): their last message is the one being written. */
  working?: ReadonlySet<string>
  now?: number
  order: "activity" | "name"
}): ProjectCard[] {
  const home = input.home
  const now = input.now ?? Date.now()
  const owner = (session: SessionInfo) =>
    home && (session.projectID === home.id || pathKey(session.location.directory) === pathKey(home.directory))
      ? "home"
      : homeProjectForSession(session, input.projects)?.worktree
  const byOwner = Map.groupBy(input.sessions, owner)
  const card = (key: string, name: string, project?: HomeProject): ProjectCard => {
    const chats = byOwner.get(key) ?? []
    const updated = chats.length
      ? Math.max(...chats.map((item) => lastMoment(item, input.working ?? new Set(), now)))
      : undefined
    return {
      key,
      project,
      name,
      chats: chats.length,
      running: chats.filter((item) => input.running.has(item.id)).length,
      updated,
    }
  }
  const cards = input.projects.map((project) => card(project.worktree, displayName(project), project))
  const sorted =
    input.order === "name"
      ? cards.toSorted((a, b) => a.name.localeCompare(b.name))
      : cards.toSorted((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
  if (!home) return sorted
  const outside = card("home", "")
  if (input.order === "name") return [...sorted, outside]
  const at = sorted.findIndex((item) => (item.updated ?? 0) < (outside.updated ?? 0))
  return at === -1 ? [...sorted, outside] : [...sorted.slice(0, at), outside, ...sorted.slice(at)]
}

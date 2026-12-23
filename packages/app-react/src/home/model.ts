// What Home shows (#584): the Solid Home's session index merged with live sessions, its records
// and day groups. The index and merge logic is reused from the Solid app. Records and grouping are
// ported: the Solid records module types its projects with the Solid layout store, and the
// grouping lives in its Solid controller.

import {
  HOME_SESSION_LIMIT,
  mergeHomeSessionIndex,
  retainHomeSessions,
} from "@opencode/app/react-reuse/home-session-index"
import { pathKey } from "@opencode/app/react-reuse/path-key"
import type { Project, SessionInfo } from "@opencode/client/promise"
import { getFilename } from "@opencode/util/path"
import type { LocalProject } from "../core/server-state"
import { lastMoment } from "../shell/sessions/rows"

export type HomeProject = LocalProject & {
  id?: string
  name?: string
  description?: string
  sandboxes?: readonly string[]
}
export type HomeSessionRecord = { session: SessionInfo; project: HomeProject; projectName: string }
export type HomeSessionGroup = { id: "today" | "yesterday" | "older"; title: string; sessions: HomeSessionRecord[] }

/** Open projects with the server's name for each, matched by directory — or, for a project opened
 *  under another path (a link, a repository subfolder), by the id the engine resolved it to (#1031). */
export function homeProjects(
  local: LocalProject[],
  known: Project[],
  resolved: Readonly<Record<string, string>> = {},
): HomeProject[] {
  return local.map((project) => {
    const id = resolved[pathKey(project.worktree)]
    const info =
      known.find((item) => item.canonical === project.worktree) ??
      (id ? known.find((item) => item.id === id) : undefined)
    return info
      ? { ...project, id: info.id, name: info.name, description: info.description, sandboxes: info.sandboxes }
      : project
  })
}

/** The engine's catch-all for folders outside any repository: not a project of its own. */
export const GLOBAL_PROJECT = "global"

/**
 * Every project of the machine (#1031): the window's, then those the engine knows and the window has
 * not opened (made on the phone, in the console) — except the ones the person closed here, the
 * machine's home (chats outside projects) and the engine's global catch-all.
 */
export function machineProjects(
  opened: readonly HomeProject[],
  known: readonly Project[],
  input: { closed: readonly string[]; home?: string },
): HomeProject[] {
  const ids = new Set(opened.flatMap((project) => (project.id ? [project.id] : [])))
  const paths = new Set(opened.map((project) => pathKey(project.worktree)))
  const closed = new Set(input.closed.map(pathKey))
  const more = known
    .filter(
      (item) =>
        item.id !== GLOBAL_PROJECT &&
        item.id !== input.home &&
        !ids.has(item.id) &&
        !paths.has(pathKey(item.canonical)) &&
        !closed.has(pathKey(item.canonical)),
    )
    .toSorted((a, b) => b.time.updated - a.time.updated)
    .map((item) => ({
      worktree: item.canonical,
      expanded: false,
      id: item.id,
      name: item.name,
      description: item.description,
      sandboxes: item.sandboxes,
    }))
  return [...opened, ...more]
}

export function homeRecords(input: {
  fetched: SessionInfo[]
  known: SessionInfo[]
  projects: HomeProject[]
  directories?: string[]
  /** The selected project's engine id: its chats filed elsewhere (the phone's canonical path) count too. */
  projectID?: string
  /** Sessions Home does not show: archived or side conversations (Buff marks), or just deleted. */
  hidden?: ReadonlySet<string>
  /** The chats the AI answers in now (#1231): their last message is the one being written. */
  working?: ReadonlySet<string>
  now: number
  /** Search reads every retained record; the list shows the first HOME_SESSION_LIMIT. */
  limit?: number
}) {
  const hidden = input.hidden
  const merged = mergeHomeSessionIndex(input.fetched, input.known).filter((session) => !hidden?.has(session.id))
  const sessions = retainHomeSessions(merged, HOME_SESSION_LIMIT, input.now)
  const directories = input.directories ? new Set(input.directories.map(pathKey)) : undefined
  const byID = input.projectID !== GLOBAL_PROJECT ? input.projectID : undefined
  const visible = directories
    ? sessions.filter(
        (session) => directories.has(pathKey(session.location.directory)) || (!!byID && session.projectID === byID),
      )
    : sessions
  return [...new Map(visible.map((session) => [session.id, session] as const)).values()]
    .sort(compareSessionTime(input.working ?? new Set(), input.now))
    .slice(0, input.limit ?? HOME_SESSION_LIMIT)
    .map((session): HomeSessionRecord => {
      const project = homeProjectForSession(session, input.projects) ?? {
        id: session.projectID,
        worktree: session.location.directory,
        expanded: false,
      }
      return { session, project, projectName: displayName(project) }
    })
}

export const displayName = (project: { name?: string; worktree: string }) =>
  project.name || getFilename(project.worktree) || project.worktree

const compareSessionTime = (working: ReadonlySet<string>, now: number) => (a: SessionInfo, b: SessionInfo) => {
  const updated = lastMoment(b, working, now) - lastMoment(a, working, now)
  if (updated !== 0) return updated
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

// Worktree inventories load on demand, so a worktree session may not match any directory yet; the
// session's project ID still identifies its added project.
export function homeProjectForSession(session: SessionInfo, projects: readonly HomeProject[]) {
  const directory = pathKey(session.location.directory)
  return (
    projects.find(
      (item) =>
        pathKey(item.worktree) === directory || item.sandboxes?.some((sandbox) => pathKey(sandbox) === directory),
    ) ?? projects.find((item) => item.id === session.projectID)
  )
}

export function groupSessions(
  records: HomeSessionRecord[],
  working: ReadonlySet<string>,
  now: Date,
  titles: { today: string; yesterday: string; older: string; recent: string },
): HomeSessionGroup[] {
  const today = localDay(now)
  const yesterday = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const day = (record: HomeSessionRecord) => localDay(new Date(lastMoment(record.session, working, now.getTime())))
  const todaySessions = records.filter((record) => day(record) === today)
  const yesterdaySessions = records.filter((record) => day(record) === yesterday)
  const olderSessions = records.filter((record) => day(record) !== today && day(record) !== yesterday)
  const groups: HomeSessionGroup[] = [
    { id: "today", title: titles.today, sessions: todaySessions },
    { id: "yesterday", title: titles.yesterday, sessions: yesterdaySessions },
    {
      id: "older",
      title: todaySessions.length === 0 && yesterdaySessions.length === 0 ? titles.recent : titles.older,
      sessions: olderSessions,
    },
  ]
  return groups.filter((group) => group.sessions.length > 0)
}

function localDay(date: Date) {
  return date.getFullYear() * 10_000 + date.getMonth() * 100 + date.getDate()
}

/** A search row's identity: the same session can be listed once per directory. */
export const homeSearchKey = (record: HomeSessionRecord) =>
  `${pathKey(record.session.location.directory)}:${record.session.id}`

/** Records whose title or project name contain the query, case-insensitively; the exact ID match first. */
export function searchHomeRecords(
  records: readonly HomeSessionRecord[],
  query: string,
  label: (record: HomeSessionRecord) => string,
  exact?: HomeSessionRecord,
) {
  const value = query.trim().toLowerCase()
  if (!value) return []
  const found = records.filter((record) => `${label(record)} ${record.projectName}`.toLowerCase().includes(value))
  if (!exact || found.some((record) => record.session.id === exact.session.id)) return found
  return [exact, ...found]
}

export type HomeSelection = { server?: string; directory?: string }

/** Selecting the selected project again goes back to all of the server's projects. */
export function toggleHomeSelection(current: HomeSelection, server: string, directory: string): HomeSelection {
  if (current.server === server && current.directory === directory) return { server }
  return { server, directory }
}

/** The step through search results the arrow keys take, wrapping around. */
export function moveSearchKey(keys: readonly string[], active: string, delta: number) {
  if (keys.length === 0) return ""
  const index = keys.indexOf(active)
  return keys[((index === -1 ? 0 : index) + delta + keys.length) % keys.length] ?? ""
}

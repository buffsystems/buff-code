// The window's chats, projects and message matches as the one chat search takes them (#1032) —
// the same search the web client and the phone app show (`@buff/ui`). Pure.

import type { SearchChat, SearchHit, SearchProject } from "@buff/ui/react"
import { pathKey } from "@opencode/app/react-reuse/path-key"
import type { BuffSearch } from "@opencode/schema/buff-search"
import type { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { displayName, type HomeProject } from "../../home/model"
import type { Row } from "./rows"

/** The project a folder belongs to: the deepest one it lies in (a chat may start in a subfolder). */
function projectOf(directory: string | undefined, projects: readonly HomeProject[]) {
  if (!directory) return undefined
  const at = pathKey(directory)
  return projects
    .filter((project) => {
      const root = pathKey(project.worktree)
      return at === root || at.startsWith(`${root}/`) || at.startsWith(`${root}\\`)
    })
    .toSorted((a, b) => b.worktree.length - a.worktree.length)[0]
}

/** A project in the search goes by its folder: that is what the window opens. */
export function searchProjects(projects: readonly HomeProject[]): SearchProject[] {
  return projects.map((project) => ({ id: project.worktree, name: displayName(project) }))
}

/** Every chat of the machine with its project's name; a chat outside projects names none. */
export function searchChats(
  rows: readonly Row[],
  projects: readonly HomeProject[],
  icons: BuffSessionMarks.State["icons"] = {},
): SearchChat[] {
  return rows.map((row) => {
    const icon = icons[row.id]
    const project =
      projects.find((item) => item.id !== undefined && item.id === row.session.projectID) ??
      projectOf(row.session.location.directory, projects)
    return {
      id: row.id,
      title: row.title,
      updated: row.updated,
      projectId: project?.worktree ?? null,
      ...(project ? { project: displayName(project) } : {}),
      ...(icon ? { icon } : {}),
    }
  })
}

/** The engine's matches inside messages as the search's rows. */
export function searchHits(results: readonly BuffSearch.Result[], projects: readonly HomeProject[]): SearchHit[] {
  return results.map((result) => {
    const project = projectOf(result.directory, projects)
    return {
      chat: result.sessionID,
      message: result.messageID,
      title: result.title ?? "",
      projectId: project?.worktree ?? null,
      ...(project ? { project: displayName(project) } : {}),
      role: result.role,
      time: result.time,
      before: result.fragment.before,
      match: result.fragment.match,
      after: result.fragment.after,
      more: result.more,
    }
  })
}

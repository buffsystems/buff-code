// Buff's own pages reached from the shell (#447, #448): the machine's projects (#1031), automations and
// workflows.

import { FolderKanban, Repeat, Workflow, type LucideIcon } from "lucide-react"

export type PageEntry = {
  path: "/projects" | "/automations" | "/workflows"
  route: "projects" | "automations" | "workflows"
  /** English source; translated through BuffI18n. */
  title: string
  icon: LucideIcon
  action: string
}

export const PAGE_ENTRIES: readonly PageEntry[] = [
  { path: "/projects", route: "projects", title: "Projects", icon: FolderKanban, action: "buff-projects" },
  { path: "/automations", route: "automations", title: "Automations", icon: Repeat, action: "buff-automations" },
  { path: "/workflows", route: "workflows", title: "Workflows", icon: Workflow, action: "buff-workflows" },
]

// The server (and project) a settings page reads (#584), ported from the Solid window's
// SettingsServerDataScope: its connection, its live controller and the directory its catalogs are
// read in — the project for project pages, else the server's own.

import { createContext, use, type ReactNode } from "react"
import type { Server, ServerConnection } from "../core/servers"
import { useServer } from "../react/core"
import { useLocation } from "../react/location"
import type { SettingsProject } from "./inventory"

export type SettingsScope = {
  conn: ServerConnection
  server: Server
  /** The directory the server's catalogs (models, MCPs, skills) are read in; undefined: global. */
  directory?: string
  project?: SettingsProject
}

const ScopeContext = createContext<SettingsScope | undefined>(undefined)

export function SettingsScopeProvider(props: {
  conn: ServerConnection
  project?: SettingsProject
  children?: ReactNode
}) {
  const server = useServer(props.conn)
  const directory = props.project?.worktree
  // A project's pages show its place, as the Solid window's LocationProvider around them: its
  // catalogs and its worktree inventory are read (and discovered) while they are open.
  useLocation(server, props.project?.worktree, !!props.project)
  return (
    <ScopeContext value={{ conn: props.conn, server, directory, project: props.project }}>
      {props.children}
    </ScopeContext>
  )
}

export function useSettingsScope() {
  const scope = use(ScopeContext)
  if (!scope) throw new Error("useSettingsScope must be used inside SettingsScopeProvider")
  return scope
}

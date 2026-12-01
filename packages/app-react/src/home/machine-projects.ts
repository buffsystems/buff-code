// The machine's projects as the window shows them (#1031): its own open projects matched to the
// engine's — by folder, or by the id the engine resolves a folder to (a link, a repository subfolder)
// — then every project the engine knows (made on the phone, in the console), and the machine's home
// (where chats outside projects live), read from the engine's default location.

import { pathKey } from "@opencode/app/react-reuse/path-key"
import { useQueries, useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import type { Server } from "../core/servers"
import { useConnection, useServerData, useServerProjects } from "../react/core"
import { homeProjects, machineProjects, type HomeProject } from "./model"

export type MachineHome = { id: string; directory: string }

export function useMachineProjects(server: Server): {
  list: HomeProject[]
  home?: MachineHome
} {
  const projects = useServerProjects(server)
  const known = useServerData(server, (state) => state.project.info)
  const enabled = useConnection(server).status === "connected"
  const canonical = useMemo(() => new Set(Object.values(known).map((item) => pathKey(item.canonical))), [known])
  const unmatched = projects.list.filter((project) => !canonical.has(pathKey(project.worktree)))
  const resolved = useQueries({
    queries: unmatched.map((project) => ({
      queryKey: ["location-project", server.key, project.worktree],
      enabled,
      staleTime: Infinity,
      queryFn: () =>
        server
          .api()
          .location.get({ location: { directory: project.worktree } })
          .then((info) => [pathKey(project.worktree), info.project.id] as const),
    })),
  })
  const ids = resolved.flatMap((query) => (query.data ? [query.data] : []))
  const key = ids.map(([path, id]) => `${path}=${id}`).join("|")
  const home = useQuery({
    queryKey: ["machine-home", server.key],
    enabled,
    staleTime: Infinity,
    queryFn: () =>
      server
        .api()
        .location.get()
        .then((info): MachineHome => ({ id: info.project.id, directory: info.directory })),
  })
  const list = useMemo(
    () =>
      machineProjects(
        homeProjects(projects.list, Object.values(known), Object.fromEntries(ids)),
        Object.values(known),
        {
          closed: projects.recentlyClosed,
          home: home.data?.id,
        },
      ),
    // `ids` is rebuilt each render; its contents are keyed by `key`.
    [projects.list, projects.recentlyClosed, known, key, home.data?.id],
  )
  return { list, home: home.data }
}

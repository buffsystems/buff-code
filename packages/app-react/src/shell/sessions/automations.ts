// The machine's automations, read every minute and again when a run starts or ends (#1031, #1100):
// «Scheduled» and the runs' rows of the chats read the one list.

import { BuffAutomation } from "@opencode/schema/buff-automation"
import { useQuery } from "@tanstack/react-query"
import { useEffect } from "react"
import type { Server } from "../../core/servers"

const REFRESH_MS = 60_000

/** undefined — not come yet. */
export function useAutomations(server: Server): readonly BuffAutomation.Automation[] | undefined {
  const list = useQuery({
    queryKey: ["buff-automations", server.key],
    queryFn: () =>
      server
        .api()
        .rpc(BuffAutomation.Rpc)
        .list({})
        .then((result) => result.automations),
    refetchInterval: REFRESH_MS,
  })
  const refetch = list.refetch
  // A run starts and ends as a chat's turn: its mark follows without waiting for the next read.
  useEffect(
    () =>
      server.event.listen((event) => {
        if (event.type.startsWith("session.execution.")) void refetch()
      }),
    [server, refetch],
  )
  return list.data
}

export type RunNote = "paused" | "deleted"

/** Paused, or gone from a list that came; before the list comes nothing is said. */
export function runNote(
  automations: readonly BuffAutomation.Automation[] | undefined,
  id: string,
): RunNote | undefined {
  if (!automations) return undefined
  const automation = automations.find((item) => item.id === id)
  if (!automation) return "deleted"
  return automation.paused ? "paused" : undefined
}

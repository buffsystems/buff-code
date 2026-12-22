// The chats whose background work still goes (#1215): their turn is over, yet they will go on by
// themselves. The service knows them; the list is read again when a turn begins or ends and
// when a task starts, ends or is stopped (#1226).

import { BuffBackground } from "@opencode/schema/buff-background"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo } from "react"
import type { Server } from "../../core/servers"
import { useConnection } from "../../react/core"

const RELOAD: ReadonlySet<string> = new Set(BuffBackground.WAITING_CHANGES)
const keyOf = (server: Server) => ["background-chats", server.key]

/** Once per list: keeps what `useBackgroundChats` reads fresh. */
export function useBackgroundChatsSync(server: Server) {
  const client = useQueryClient()
  useEffect(
    () =>
      server.event.listen((event) => {
        if (RELOAD.has(event.type)) void client.invalidateQueries({ queryKey: keyOf(server) })
      }),
    [server, client],
  )
}

/** Whether a chat waits for its background work, and how many tasks it holds (#1226). */
export interface BackgroundChats {
  waits: ReadonlySet<string>
  counts: ReadonlyMap<string, number>
}

const NONE = { sessions: [], tasks: [] }

export function useBackgroundChats(server: Server): BackgroundChats {
  const connected = useConnection(server).status === "connected"
  const chats = useQuery({
    queryKey: keyOf(server),
    enabled: connected,
    // An older service does not know the question: its chats show as before.
    queryFn: () =>
      server
        .api()
        .rpc(BuffBackground.Rpc)
        .waiting(undefined)
        .then(
          (got) => got,
          () => NONE,
        ),
    retry: false,
    staleTime: Infinity,
  })
  return useMemo(
    () => ({ waits: new Set(chats.data?.sessions), counts: BuffBackground.counts(chats.data?.tasks ?? []) }),
    [chats.data],
  )
}

// The chats the AI is answering in right now (#1231): the lists date them by the present, so a chat
// at work never looks hours old and stands above the finished ones until its answer is done.

import { useMemo } from "react"
import type { Server } from "../../core/servers"
import { useServerData } from "../../react/core"
import { shallowEqual } from "../../react/use-store"
import { useShellSettings } from "../settings-context"
import { workingChats } from "./status"

export function useWorkingChats(server: Server): ReadonlySet<string> {
  const autoApprove = useShellSettings((settings) => settings.autoApprove)
  const ids = useServerData(server, (state) => workingChats(state, autoApprove), shallowEqual)
  return useMemo(() => new Set(ids), [ids])
}

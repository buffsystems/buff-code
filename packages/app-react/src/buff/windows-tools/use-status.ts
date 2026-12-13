// The Windows command-line tools' status (#1135), followed live: the first answer from the rpc,
// then every changed event — it carries the status itself. Undefined while unknown or unreachable.

import { BuffWindowsTools } from "@opencode/schema/buff-windows-tools"
import { useEffect, useState } from "react"
import type { Server } from "../../core/servers"
import { useConnection } from "../../react/core"

export function useWindowsToolsStatus(server: Server) {
  const connected = useConnection(server).status === "connected"
  const [status, setStatus] = useState<BuffWindowsTools.Status>()
  useEffect(() => {
    if (!connected) return
    const rpc = server.api().rpc(BuffWindowsTools.Rpc)
    void rpc.status(undefined).then(setStatus, () => setStatus(undefined))
    return rpc.events.on("changed", (event) => setStatus(event.data))
  }, [connected, server])
  const rpc = () => server.api().rpc(BuffWindowsTools.Rpc)
  return {
    status,
    install: () => rpc().install(undefined).then(setStatus),
    remove: () => rpc().remove(undefined).then(setStatus),
  }
}

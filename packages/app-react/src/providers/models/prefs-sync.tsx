// The model visibility choices of the window and of every connected server are one list (#743,
// #1203): the window hands its own over on every connect and change, the service puts them together
// with the ones made in the console, and the window takes the result back — also when it changes there.

import { BuffModelPrefs } from "@opencode/schema/buff-model-prefs"
import { useCallback, useEffect } from "react"
import { useRpcChanged } from "../../buff/settings/rpc"
import type { ServerConnection } from "../../core/servers"
import { serverKey } from "../../core/servers"
import { usePlatform } from "../../platform/context"
import { useConnection, useServer, useServers } from "../../react/core"
import { useStore } from "../../react/use-store"
import { modelPreferences } from "./preferences"

function SyncOne(props: { conn: ServerConnection }) {
  const server = useServer(props.conn)
  const connected = useConnection(server).status === "connected"
  const prefs = modelPreferences(usePlatform().storage)
  const ready = useStore(prefs.loaded, (value) => value)
  const user = useStore(prefs.store, (state) => state.user)
  const take = useCallback(
    () =>
      server
        .api()
        .rpc(BuffModelPrefs.Rpc)
        .prefs({})
        .then((kept) => prefs.adopt(kept.user)),
    [server, prefs],
  )
  useEffect(() => {
    if (!connected || !ready) return
    // A server without the RPC (an older service) just refuses: nothing to show for it.
    void server
      .api()
      .rpc(BuffModelPrefs.Rpc)
      .setPrefs({ user })
      .then(take)
      .catch(() => undefined)
  }, [connected, ready, user, server, take])
  useRpcChanged(
    connected && ready,
    (signal) => server.api().rpc(BuffModelPrefs.Rpc).events.subscribe("changed", { signal }),
    () => void take().catch(() => undefined),
  )
  return null
}

export function ModelPrefsSync() {
  const servers = useServers()
  return (
    <>
      {servers.map((conn) => (
        <SyncOne key={serverKey(conn)} conn={conn} />
      ))}
    </>
  )
}

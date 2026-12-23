// «Settings → Help improve the model» (#1237): the offer on or off, the chats to send, what was
// sent and its deletion. The machine's service (`buff.improve`) does the work and tells of changes.

import { improveSentId, improveSentRows, ImproveSettings, improveWords } from "@buff/ui/react"
import type { BuffImprove } from "@opencode/schema/buff-improve"
import { useCallback, useEffect, useState } from "react"
import { improveRpc, refreshImprove, useImprove } from "../../buff/improve/use-improve"
import { SettingsBody, SettingsHeader } from "../kit"
import { useSettingsScope } from "../scope"

export function SettingsImprove() {
  const { server } = useSettingsScope()
  const improve = useImprove(server)
  const [sent, setSent] = useState<readonly BuffImprove.Sent[]>([])
  const failed = improve.failed

  const load = useCallback(async () => {
    await refreshImprove(server)
    setSent(await improveRpc(server).sent(undefined))
  }, [server])

  useEffect(() => {
    const stop = new AbortController()
    const reload = () => void load().catch(failed)
    improveRpc(server).events.on("changed", reload, { signal: stop.signal })
    reload()
    return () => stop.abort()
  }, [load, server])

  const act = (call: Promise<unknown>) => void call.then(load).catch(failed)
  const rpc = improveRpc(server)
  const status = improve.status
  return (
    <>
      <SettingsHeader title={improveWords(improve.locale)("action")} />
      <SettingsBody sectioned>
        {status && (
          <ImproveSettings
            headed
            ask={!status.off}
            every={status.every}
            signedIn={status.signedIn}
            closed={!status.available}
            sent={improveSentRows(sent, Date.now(), improve.locale)}
            onAsk={(next) => act(rpc.answer({ answer: next ? "on" : "no" }))}
            onPick={() => void improve.pick()}
            onRemove={(id) => {
              const chat = sent.find((one) => improveSentId(one) === id)
              if (chat) act(rpc.remove({ id: chat.id, machine: chat.machine }))
            }}
            onRemoveAll={() => act(rpc.removeAll(undefined))}
          />
        )}
      </SettingsBody>
    </>
  )
}

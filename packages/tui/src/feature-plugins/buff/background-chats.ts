import { createMemo, createResource, onCleanup, onMount } from "solid-js"
import { BuffBackground } from "@opencode/schema/buff-background"
import { useClient } from "../../context/client"

/**
 * Чаты, чья фоновая работа ещё идёт (#1215): ход закончен, но чат продолжит сам. Знает служба;
 * список перечитывается, когда ход начался или кончился и когда фоновая задача началась, кончилась или остановлена.
 */
export function useBackgroundChats() {
  const client = useClient()
  const rpc = client.api.rpc(BuffBackground.Rpc)
  const [chats, { refetch }] = createResource<{ sessions: readonly string[]; tasks?: readonly BuffBackground.Task[] }>(
    () =>
      rpc.waiting(undefined).then(
        (got) => got,
        () => ({ sessions: [] }),
      ),
    { initialValue: { sessions: [] } },
  )
  onMount(() => {
    for (const type of BuffBackground.WAITING_CHANGES) onCleanup(client.event.on(type, () => void refetch()))
  })
  const counts = createMemo(() => BuffBackground.counts(chats.latest.tasks ?? []))
  return {
    has: (sessionID: string) => chats.latest.sessions.includes(sessionID),
    /** Сколько фоновых задач у чата (#1226). */
    count: (sessionID: string) => counts().get(sessionID) ?? 0,
  }
}

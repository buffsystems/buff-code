import { createResource, onCleanup, onMount } from "solid-js"
import { BuffSessionMarks as Marks } from "@opencode/schema/buff-session-marks"
import { useClient } from "../../context/client"

/**
 * Отметки сессий в консоли (#452): закрепление и архив — те же, что в окне (хранит ядро).
 * Без службы Buff отметок нет: список ведёт себя как раньше.
 */
export function useSessionMarks() {
  const client = useClient()
  const rpc = client.api.rpc(Marks.Rpc)
  const [state, { mutate, refetch }] = createResource(() => rpc.get(undefined).catch(() => Marks.EMPTY), {
    initialValue: Marks.EMPTY,
  })
  onMount(() => {
    // Новый побочный диалог (#470) уходит из списка сразу.
    for (const type of ["rpc.buff.session-marks.changed", "rpc.buff.side.opened"] as const)
      onCleanup(client.event.on(type, () => void refetch()))
  })
  const current = () => state.latest ?? Marks.EMPTY
  return {
    pinned: () => current().pinned,
    isPinned: (sessionID: string) => current().pinned.includes(sessionID),
    isArchived: (sessionID: string) => current().archived.includes(sessionID),
    /** Побочный диалог (#470): живёт во вкладке своей сессии, в списке его нет. */
    isSide: (sessionID: string) => Marks.isSide(current(), sessionID),
    /** Свой значок чата (#1241). */
    icon: (sessionID: string) => current().icons?.[sessionID],
    /** Недавно выбранные значки (#1263), последний — первым. */
    recentIcons: () => Marks.recentIcons(current()),
    /** Чаты со своими отметками: закреплённые и со значком. */
    marked: () => [...new Set([...current().pinned, ...Object.keys(current().icons ?? {})])],
    change: (input: Marks.Change) => rpc.change(input).then(mutate),
  }
}

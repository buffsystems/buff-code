// Handing chats over to improve the model (#1237) in the window: what the machine's service
// (`buff.improve`) says about it, the list of past chats, one chat from its own menu. The machine
// sends in the background; the settings show how far it is.

import { improveChatRows, ImproveOne, ImprovePick, improveWords } from "@buff/ui/react"
import type { BuffImprove } from "@opencode/schema/buff-improve"
import { BuffImprove as Improve } from "@opencode/schema/buff-improve"
import { createStore, type Store } from "../../core/store"
import type { Server } from "../../core/servers"
import { useDialog, type DialogStack } from "../../dialog/dialogs"
import { useI18n } from "../../i18n/provider"
import { useStore } from "../../react/use-store"
import { showToast } from "../../shell/notifications/toast"

type Locale = "ru" | "en"

export const improveRpc = (server: Server) => server.api().rpc(Improve.Rpc)

const statuses = new Map<string, Store<BuffImprove.Status | null>>()

/** What the server last said; null — not known yet. One per server, for every menu and page. */
export function improveStatus(server: Server): Store<BuffImprove.Status | null> {
  const known = statuses.get(server.key)
  if (known) return known
  const made = createStore<BuffImprove.Status | null>(null)
  statuses.set(server.key, made)
  return made
}

/** Ask the machine again; a machine that does not answer leaves what was known. */
export async function refreshImprove(server: Server): Promise<BuffImprove.Status | null> {
  const status = await improveRpc(server)
    .status(undefined)
    .catch(() => null)
  if (status) improveStatus(server).set(() => status)
  return status
}

function improveFailed(cause: unknown, locale: Locale, t: (text: string) => string) {
  const message =
    typeof cause === "object" && cause && "message" in cause && typeof cause.message === "string" ? cause.message : ""
  showToast({
    title: improveWords(locale)("action"),
    description: t(message || "The Buff Code service did not answer."),
    variant: "error",
  })
}

/** On their way: said once, the settings follow them. */
const onTheWay = (locale: Locale) => {
  const say = improveWords(locale)
  showToast({ title: say("action"), description: say("sending") })
}

/** Which past chats to send; resolves with whether any went. */
export async function pickChats(server: Server, dialog: DialogStack, locale: Locale): Promise<boolean> {
  const rpc = improveRpc(server)
  const chats = improveChatRows(await rpc.chats(undefined), Date.now(), locale)
  const ids = await new Promise<string[]>((resolve) =>
    dialog.show((close) => {
      const answer = (picked: string[]) => (close(), resolve(picked))
      return <ImprovePick open chats={chats} onSend={answer} onClose={() => answer([])} />
    }),
  )
  if (!ids.length) return false
  await rpc.send({ chats: ids })
  onTheWay(locale)
  return true
}

/** One chat, from its own menu. */
export async function sendChat(
  server: Server,
  dialog: DialogStack,
  locale: Locale,
  chat: { id: string; title: string },
  failed: (cause: unknown) => void,
): Promise<void> {
  const rpc = improveRpc(server)
  const say = improveWords(locale)
  if (!(await rpc.chats(undefined)).some((one) => one.id === chat.id))
    return void showToast({ title: say("action"), description: say("oneAlready") })
  dialog.show((close) => (
    <ImproveOne
      open
      title={chat.title}
      onClose={close}
      onSend={() => {
        close()
        void rpc.send({ chats: [chat.id] }).then(() => onTheWay(locale), failed)
      }}
    />
  ))
}

/** What a menu needs: whether chats can be handed over from this machine, and the way in. */
export function useImprove(server: Server) {
  const dialog = useDialog()
  const i18n = useI18n()
  const locale: Locale = i18n.locale === "ru" ? "ru" : "en"
  const status = useStore(improveStatus(server), (value) => value)
  const failed = (cause: unknown) => improveFailed(cause, locale, i18n.buff.t)
  return {
    status,
    locale,
    failed,
    label: improveWords(locale)("action"),
    pick: () => pickChats(server, dialog, locale).catch((cause: unknown) => (failed(cause), false)),
    one: (chat: { id: string; title: string }) => void sendChat(server, dialog, locale, chat, failed).catch(failed),
  }
}

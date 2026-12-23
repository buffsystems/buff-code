import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { failureMessage } from "@opencode/schema/buff-failure"
import { BuffImprove } from "@opencode/schema/buff-improve"
import { createEffect, createSignal, onCleanup, onMount } from "solid-js"
import {
  DialogImproveOffer,
  DialogImproveOne,
  DialogImprovePick,
  DialogImproveThanks,
  type ImproveAnswer,
} from "../../component/dialog-improve"
import { showAlone } from "./harness-alone"
import { sentLine } from "./improve-view"
import { n, t } from "./locale"

/**
 * «Помочь улучшить модель» в консоли (#1237): предложение — раз в столько-то новых чатов, только
 * когда ни один чат не работает и других диалогов нет; /improve — передать этот чат или выбрать
 * прошлые, посмотреть и удалить отправленное, включить и выключить предложение. Работу ведёт служба
 * (rpc `buff.improve`), как и для окна.
 */

/** Ответ модели сначала дочитывают: предложение ждёт тишины. */
const QUIET_MS = 3000

function Improve(props: { context: Context }) {
  const { context } = props
  const rpc = context.client.rpc(BuffImprove.Rpc)
  const at = () => ({ location: context.location })
  const dialog = context.ui.dialog
  const say = (message: string, variant: "success" | "error" | "info") => context.ui.toast.show({ message, variant })
  const failed = (cause: unknown) => say(t(failureMessage(cause, "The Buff Code service did not answer.")), "error")
  const [connected, setConnected] = createSignal(false)
  const working = () => context.data.session.list().some((one) => context.data.session.status(one.id) === "running")
  let open: { close: () => void; elsewhere?: boolean } | undefined
  let pending = false

  const shown = <A,>(render: Parameters<typeof showAlone<A>>[1]) => showAlone<A>(dialog, render, undefined, working)
  const select = <A,>(options: Parameters<typeof dialog.select<A>>[0]) =>
    dialog.select<A>(options).finally(() => dialog.clear())

  /** Выбор прошлых чатов; true — что-то ушло. */
  const pick = async (): Promise<boolean> => {
    const chats = await rpc.chats(undefined, at())
    if (!chats.length) return (say(t("There are no new chats to send"), "info"), false)
    const ids = await showAlone<string[]>(dialog, (answer) => (
      <DialogImprovePick chats={chats} onSend={answer} onCancel={() => answer([])} />
    )).answered
    if (!ids?.length) return false
    await rpc.send({ chats: ids }, at())
    say(t("Sending…"), "info")
    return true
  }

  const one = async (id: string) => {
    const chat = (await rpc.chats(undefined, at())).find((item) => item.id === id)
    if (!chat) return say(t("This chat has already been sent or is waiting to be sent"), "info")
    const send = await showAlone<boolean>(dialog, (answer) => (
      <DialogImproveOne title={chat.title.trim() || t("Untitled")} onAnswer={answer} />
    )).answered
    if (!send) return
    await rpc.send({ chats: [id] }, at())
    say(t("Sending…"), "info")
  }

  const offer = async () => {
    // Само предложение молчит, когда служба не ответила: человек ни о чём не просил.
    const status = pending ? undefined : await rpc.status(undefined, at()).catch(() => undefined)
    if (!status?.offer || pending) return
    pending = true
    try {
      const dialogOf = shown<ImproveAnswer>((answer) => <DialogImproveOffer onAnswer={answer} />)
      const mine = { close: dialogOf.close, elsewhere: false }
      open = mine
      const answer = (await dialogOf.answered) ?? "later"
      open = undefined
      // На предложение ответили в другом месте: отсюда отвечать нечего.
      if (mine.elsewhere) return
      // «Поделиться» и ничего не выбрать — то же, что «позже».
      if (answer === "share" && (await pick())) return
      await rpc.answer({ answer: answer === "no" ? "no" : "later" }, at())
      if (answer === "no")
        await showAlone<true>(dialog, (done) => <DialogImproveThanks onClose={() => done(true)} />).answered
    } finally {
      pending = false
    }
  }

  const sent = async (signedIn: boolean) => {
    const chats = await rpc.sent(undefined, at())
    if (!chats.length) return say(t("Nothing has been sent yet"), "info")
    const chosen = await select<BuffImprove.Sent | "all">({
      title: t("Chats you sent"),
      options: [
        ...chats.map((chat) => ({
          title: chat.title.trim() || t("Untitled"),
          value: chat,
          description: sentLine(chat, Date.now()),
        })),
        {
          title: t("Delete all"),
          value: "all" as const,
          ...(signedIn
            ? {}
            : {
                description: t(
                  "You are not signed in, so what you sent can only be deleted from the computer that sent it.",
                ),
              }),
        },
      ],
    })
    if (!chosen) return
    const all = chosen === "all"
    const sure = await dialog
      .confirm({
        title: all ? t("Delete all the chats you sent?") : t("Delete the chat you sent?"),
        message: t(
          "We will erase our copies; your own chats stay where they are. If the model has already been trained on them, that cannot be undone.",
        ),
        label: { confirm: all ? t("Delete all") : t("Delete"), cancel: t("Cancel") },
      })
      .finally(() => dialog.clear())
    if (!sure) return
    if (all) await rpc.removeAll(undefined, at())
    else await rpc.remove({ id: chosen.id, machine: chosen.machine }, at())
    say(t("The chats are deleted."), "success")
  }

  const menu = async () => {
    const status = await rpc.status(undefined, at())
    const route = context.ui.router.current()
    const session = route.type === "session" ? context.data.session.root(route.sessionID) : undefined
    const action = await select<"one" | "pick" | "sent" | "ask">({
      title: t("Help improve the model"),
      options: [
        ...(status.available
          ? [
              ...(session ? [{ title: t("Send this chat"), value: "one" as const }] : []),
              {
                title: t("Send chats"),
                value: "pick" as const,
                description: t("Chats already sent and unchanged are not sent again"),
              },
            ]
          : []),
        { title: t("Chats you sent"), value: "sent" as const },
        {
          title: `${status.off ? "[ ]" : "[x]"} ${t("Offer to share chats")}`,
          value: "ask" as const,
          description: n(status.every, "Once every {n} new chat|Once every {n} new chats"),
        },
      ],
    })
    if (action === "one" && session) return one(session)
    if (action === "pick") return void (await pick())
    if (action === "sent") return sent(status.signedIn)
    if (action === "ask") {
      await rpc.answer({ answer: status.off ? "on" : "no" }, at())
      say(t("Saved."), "success")
    }
  }

  onMount(() => {
    const stop = new AbortController()
    onCleanup(() => stop.abort())
    void (async () => {
      for await (const _ of rpc.events.subscribe("changed", { signal: stop.signal })) {
        if (!open) continue
        const status = await rpc.status(undefined, at()).catch(() => undefined)
        if (!status || status.offer || !open) continue
        open.elsewhere = true
        open.close()
      }
    })().catch(() => undefined)
  })
  // Своё место консоль узнаёт у сервера после подключения; до этого спрашивать некого.
  createEffect(() => context.location?.directory && setConnected(true))
  createEffect(() => {
    if (!connected() || working()) return
    const timer = setTimeout(() => void offer().catch(failed), QUIET_MS)
    onCleanup(() => clearTimeout(timer))
  })

  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "buff.improve",
        title: t("Help improve the model"),
        group: t("Chat"),
        palette: true as const,
        slash: { name: "improve" },
        run: () => void menu().catch(failed),
      },
    ],
  }))
  return null
}

export default Plugin.define({
  id: "buff.improve",
  setup(context) {
    context.ui.slot({ append: "app", render: () => <Improve context={context} /> })
  },
})

import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { failureMessage } from "@opencode/schema/buff-failure"
import { BuffNews } from "@opencode/schema/buff-news"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { t } from "./locale"

/**
 * Письма о возможностях Buff Code в консоли (#978): тихая строка на начальном экране — щелчок по ней
 * или /letters подписывают почту, ✕ убирает строку насовсем. /letters показывает подписку и отписывает.
 */

const { WORDS } = BuffNews

export function NewsLine(props: { context: Context; onOpen: () => void; onClose: () => void }) {
  const text = () => props.context.theme.text
  return (
    <box flexDirection="row" gap={1} paddingLeft={2} paddingRight={2} width="100%" flexShrink={0}>
      <text fg={text().action.primary.selected} flexShrink={0}>
        ◆
      </text>
      <box flexGrow={1} flexShrink={1} minWidth={0} onMouseUp={props.onOpen}>
        <text fg={text().muted}>
          {t(WORDS.title)} · <span style={{ fg: text().action.primary.selected }}>/letters</span>
        </text>
      </box>
      <text fg={text().muted} flexShrink={0} onMouseUp={props.onClose}>
        ✕
      </text>
    </box>
  )
}

const rpcOf = (context: Context) => context.client.rpc(BuffNews.Rpc)

const failed = (context: Context) => (cause: unknown) =>
  context.ui.toast.show({ message: t(failureMessage(cause, "The Buff Code service did not answer.")), variant: "error" })

/** Спросить почту и попросить письмо с кнопкой; неверный адрес спрашивают снова. */
async function subscribe(context: Context, suggest: string | null, policy: string): Promise<void> {
  const agreed = `${t(WORDS.consent)} ${t(WORDS.policy)}: ${policy}`
  let value = suggest ?? ""
  let wrong: string | undefined
  for (;;) {
    const email = await context.ui.dialog.prompt({
      title: t(WORDS.title),
      description: [...(wrong ? [t(wrong)] : []), t(WORDS.text), agreed].join("\n\n"),
      placeholder: t("Your email"),
      value,
    })
    if (!email?.trim()) return
    value = email.trim()
    const { result } = await rpcOf(context).ask({ email: value, source: "console" }, { location: context.location })
    if (result !== "bad")
      return context.ui.dialog.alert({ title: t(WORDS.title), message: t(BuffNews.answered(result), { email: value }) })
    wrong = BuffNews.answered(result)
  }
}

/** Подписка, как она есть, и что с ней сделать. */
export async function letters(context: Context): Promise<void> {
  const rpc = rpcOf(context)
  const at = { location: context.location }
  const status = await rpc.status(undefined, at)
  const line = BuffNews.said(status)
  const email = status.email ?? ""
  if (!status.open) return context.ui.dialog.alert({ title: t(WORDS.title), message: t(line ?? WORDS.closed, { email }) })
  if (!line) return subscribe(context, status.suggest, status.policy)
  type Action = "again" | "other" | "off" | "on"
  const option = (value: Action, title: string) => ({ value, title: t(title) })
  const action = await context.ui.dialog.select<Action>({
    title: t(line, { email }),
    options: {
      pending: [option("again", WORDS.again), option("other", WORDS.other)],
      active: [option("other", WORDS.other), option("off", WORDS.unsubscribe)],
      off: [option("on", WORDS.resume)],
      undelivered: [option("other", WORDS.other)],
      none: [],
    }[status.state],
  })
  context.ui.dialog.clear()
  if (!action) return
  if (action === "other") return subscribe(context, null, status.policy)
  if (action === "again") {
    const { result } = await rpc.ask({ email, source: "console" }, at)
    return context.ui.dialog.alert({ title: t(WORDS.title), message: t(BuffNews.answered(result), { email }) })
  }
  await rpc.switch({ on: action === "on" }, at)
  context.ui.toast.show({ message: t(action === "on" ? WORDS.active : WORDS.off, { email }), variant: "success" })
}

/** Строка предложения; `quiet` — на экране уже есть другое предложение, второе подождёт. */
export function NewsOffer(props: { context: Context; quiet: () => boolean }) {
  const { context } = props
  const [shown, setShown] = createSignal(false)
  const rpc = rpcOf(context)
  // Служба не ответила — строки нет: человек ни о чём не просил.
  const load = () =>
    rpc.offer(undefined, { location: context.location }).then(
      (offer) => setShown(offer.show),
      () => undefined,
    )
  createEffect(() => {
    if (props.quiet() || !context.location?.directory) return
    const stop = new AbortController()
    onCleanup(() => stop.abort())
    void load()
    void (async () => {
      for await (const _ of rpc.events.subscribe("changed", { signal: stop.signal })) await load()
    })().catch(() => undefined)
  })
  const close = () => {
    setShown(false)
    void rpc.close(undefined, { location: context.location }).catch(failed(context))
  }
  context.keymap.layer(() => ({
    mode: "global",
    commands:
      shown() && !props.quiet()
        ? [{ id: "buff.news.hide-offer", title: t(WORDS.close), group: "Buff", palette: true as const, run: close }]
        : [],
  }))
  return (
    <Show when={shown() && !props.quiet()}>
      <NewsLine context={context} onOpen={() => void letters(context).catch(failed(context))} onClose={close} />
    </Show>
  )
}

function Commands(props: { context: Context }) {
  const { context } = props
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "buff.news",
        title: t(WORDS.settings),
        group: "Buff",
        palette: true as const,
        slash: { name: "letters" },
        run: () => void letters(context).catch(failed(context)),
      },
    ],
  }))
  return null
}

export default Plugin.define({
  id: "buff.news",
  setup(context) {
    context.ui.slot({ append: "app", render: () => <Commands context={context} /> })
  },
})

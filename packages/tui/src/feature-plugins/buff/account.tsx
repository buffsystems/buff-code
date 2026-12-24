import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { BuffFirstRun } from "@opencode/schema/buff-first-run"
import { createMemo, Show } from "solid-js"
import { DialogIntegration } from "../../component/dialog-integration"
import { hasConnectedProvider } from "../../util/connected-provider"
import { t } from "./locale"
import { NewsOffer } from "./news"

/**
 * Аккаунт Buff в терминале (#1238). Вошли — строка состояния называет аккаунт. Не вошли и работать
 * не на чем — тихая строка над полем ввода: сама ничего не открывает, щелчок по ней ведёт ко входу,
 * ✕ убирает её насовсем. Вход остаётся в /connect и в списке моделей.
 */

export function AccountLabel(props: { context: Context; account: string | undefined }) {
  return (
    <Show when={props.account}>
      {(account) => (
        <text fg={props.context.theme.text.muted} wrapMode="none">
          ◆ {account()}
        </text>
      )}
    </Show>
  )
}

export function SignInLine(props: { context: Context; onSignIn: () => void; onClose: () => void }) {
  const text = () => props.context.theme.text
  return (
    <box flexDirection="row" gap={1} paddingLeft={2} paddingRight={2} width="100%" flexShrink={0}>
      <text fg={text().action.primary.selected} flexShrink={0}>
        ◆
      </text>
      <box flexGrow={1} flexShrink={1} minWidth={0} onMouseUp={props.onSignIn}>
        <text fg={text().muted}>
          {t(BuffFirstRun.OFFER.text)} · <span style={{ fg: text().action.primary.selected }}>/connect</span>
        </text>
      </box>
      <text fg={text().muted} flexShrink={0} onMouseUp={props.onClose}>
        ✕
      </text>
    </box>
  )
}

export default Plugin.define({
  id: "buff.account",
  setup(context) {
    const [saved, save] = context.storage.store("offer", { initial: { closed: false } })
    const integrations = createMemo(() => context.data.location.integration.list(context.location))
    const account = createMemo(() => {
      const connection = integrations()
        ?.find((item) => item.id === BuffFirstRun.ACCOUNT)
        ?.connections.find((item) => item.type === "credential")
      if (!connection) return undefined
      return [t(BuffFirstRun.ACCOUNT_SHORT), connection.label].filter(Boolean).join(" · ")
    })
    // Пока список подключений или моделей не пришёл, строка молчит: иначе мигала бы на каждом запуске.
    const offered = createMemo(() => {
      const models = context.data.location.model.list(context.location)
      const list = integrations()
      if (saved.closed || !models || !list?.some((item) => item.id === BuffFirstRun.ACCOUNT)) return false
      const own = models.some(BuffFirstRun.ownModel) || hasConnectedProvider(list)
      return BuffFirstRun.missing({ own, account: account() !== undefined }) === "sign-in"
    })
    // Письма (#978) предлагаются, когда предложения войти нет, и пока не ясно, нужно ли оно, тоже ждут.
    const settled = createMemo(() => !!context.data.location.model.list(context.location) && !!integrations())
    const close = () => void save((draft) => void (draft.closed = true))
    const signIn = () =>
      context.ui.dialog.show(() => (
        <DialogIntegration
          integrationID={BuffFirstRun.ACCOUNT}
          autoConnect
          onConnected={() => context.ui.dialog.clear()}
        />
      ))
    const Line = () => (
      <Show when={offered()}>
        <SignInLine context={context} onSignIn={signIn} onClose={close} />
      </Show>
    )

    // Под полем ввода сессии; у домашнего экрана своя строка внизу.
    context.ui.slot({
      append: "prompt.footer.status",
      render: (input) => (
        <Show when={input.sessionID}>
          <AccountLabel context={context} account={account()} />
        </Show>
      ),
    })
    context.ui.slot({
      append: "home.footer.status",
      render: () => <AccountLabel context={context} account={account()} />,
    })
    context.ui.slot({
      append: "home.composer.top",
      render: () => (
        <>
          <Line />
          <NewsOffer context={context} quiet={() => !settled() || offered()} />
        </>
      ),
    })
    context.ui.slot({ append: "session.composer.top", render: Line })
    context.ui.slot({ append: "app", render: () => <Commands context={context} offered={offered} close={close} /> })
  },
})

function Commands(props: { context: Context; offered: () => boolean; close: () => void }) {
  props.context.keymap.layer(() => ({
    mode: "global",
    commands: props.offered()
      ? [
          {
            id: "buff.account.hide-offer",
            title: t(BuffFirstRun.OFFER.close),
            group: "Buff",
            palette: true as const,
            run: props.close,
          },
        ]
      : [],
  }))
  return null
}

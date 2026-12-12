import { createEffect, createSignal, For, Show } from "solid-js"
import type { BuffInvite } from "@opencode/schema/buff-invite"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { TextField } from "@opencode/ui/text-field"
import { createBuffInvites, GiftIcon, type BuffInvites } from "./invites"
import { InviteCodeForm, InviteLetterForm, InviteNameForm } from "./invite-forms"
import { useBuffText } from "./i18n"
import { askConfirm } from "./settings-kit"

/**
 * Раздел «Пригласить друга» в настройках провайдеров (#976): ссылка и код (одни на всех, не
 * устаревают; смена заменяет оба), имя для друга, письмо, приглашённые и скидки, код друга, пока
 * его можно ввести. Программа выключена — ни ссылки, ни писем; скидки и код остаются.
 */
export function BuffInviteSection(props: { directory: string | undefined; account?: string }) {
  const { t } = useBuffText()
  const invites = createBuffInvites(() => props.directory)
  // Вход или выход аккаунта — повод перечитать раздел.
  createEffect(() => {
    void props.account
    void invites.refresh()
  })
  return (
    <Show when={invites.info()}>
      {(info) => (
        <div class="settings-section" data-component="buff-invite-section">
          <h3 class="settings-section-title">{t("Invite a friend")}</h3>
          <div class="buff-billing">
            <Show when={info().inviter}>
              {(by) => <span class="buff-billing-note">{t("{name} invited you.", { name: by().name ?? "—" })}</span>}
            </Show>
            <Show
              when={info().on}
              fallback={
                <span class="buff-billing-note">
                  {t(
                    "Invitations are paused: the link and emails are unavailable. Discounts already given stay valid.",
                  )}
                </span>
              }
            >
              <Shared info={info()} invites={invites} />
            </Show>
            <Invited info={info()} />
            <Show when={info().mayEnterCode}>
              <InviteCodeForm invites={invites} />
            </Show>
          </div>
        </div>
      )}
    </Show>
  )
}

function Shared(props: { info: BuffInvite.Info; invites: BuffInvites }) {
  const { t } = useBuffText()
  const dialog = useDialog()
  const [busy, setBusy] = createSignal(false)
  // Имя красным — только после попытки отправить письмо без него (приёмка 12.12).
  const [nameAsked, setNameAsked] = createSignal(false)
  // Новая ссылка гасит прежние ссылку и код у всех, кому их отправили: сначала спросить (приёмка 12.12).
  const renew = async () => {
    const yes = await askConfirm(dialog, {
      title: t("Change the link?"),
      text: t(
        "The old link and code will stop working for everyone you have already sent them to. You will need to send the new ones again.",
      ),
      action: t("Change"),
    })
    if (!yes) return
    setBusy(true)
    void props.invites
      .renew()
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  return (
    <>
      <span class="buff-invite-copy">
        <GiftIcon />
        {t(
          "A {bonus} ₽ discount for you and your friend on the next payment, once your friend pays for the first time.",
          {
            bonus: props.info.discountRub,
          },
        )}
      </span>
      <TextField
        label={t("Your link")}
        value={props.info.link ?? ""}
        readOnly
        copyable
        copyKind="link"
        description={t("One for everybody, never expires.")}
      />
      <TextField
        label={t("Invitation code")}
        value={props.info.code}
        readOnly
        copyable
        description={t("Easy to say aloud: your friend types it when signing up.")}
      />
      <div class="buff-billing-actions">
        <Button size="normal" variant="ghost" disabled={busy()} data-action="buff-invite-renew" onClick={() => void renew()}>
          {t("Change link")}
        </Button>
      </div>
      <InviteNameForm info={props.info} invites={props.invites} asked={nameAsked()} />
      <InviteLetterForm info={props.info} invites={props.invites} onNeedName={() => setNameAsked(true)} />
    </>
  )
}

function Invited(props: { info: BuffInvite.Info }) {
  const { t, locale } = useBuffText()
  const states: Record<BuffInvite.State, string> = {
    sent: "Invited by email",
    joined: "Signed up",
    paid: "Subscribed",
  }
  const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "long" })
  return (
    <>
      <h4 class="settings-section-title">{t("Your invitations")}</h4>
      <div class="buff-invite-list" data-component="buff-invite-list">
        <For
          each={props.info.invited}
          fallback={<span class="buff-billing-note">{t("Nobody yet. Invited friends will appear here.")}</span>}
        >
          {(row) => (
            <div>
              <span>{row.who ?? t("Friend by link")}</span>
              <span class="buff-billing-note">
                {day(row.at)} · {t(states[row.state])}
              </span>
            </div>
          )}
        </For>
      </div>
      <Show when={props.info.discounts.length}>
        <span class="buff-billing-note">
          {t("Your discounts: {n} × {bonus} ₽. Each one is taken off a payment in turn.", {
            n: props.info.discounts.length,
            bonus: props.info.discountRub,
          })}
        </span>
      </Show>
    </>
  )
}

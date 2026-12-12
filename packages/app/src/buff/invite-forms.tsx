import { createSignal, Show } from "solid-js"
import { BuffInvite } from "@opencode/schema/buff-invite"
import { Button } from "@opencode/ui/button"
import { TextField } from "@opencode/ui/text-field"
import type { BuffInvites } from "./invites"
import { useBuffText } from "./i18n"

/** Формы раздела «Пригласить друга» (#976): решает служба, ответ — под полем. */

/** asked — человек пытался отправить письмо без имени: тогда о нехватке имени сказано красным. */
export function InviteNameForm(props: { info: BuffInvite.Info; invites: BuffInvites; asked: boolean }) {
  const { t } = useBuffText()
  const [name, setName] = createSignal(props.info.name ?? "")
  const [bad, setBad] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  // При открытии поле спокойное: красное — только после попытки сохранить или отправить письмо (приёмка 12.12).
  const [tried, setTried] = createSignal(false)
  const save = () => {
    setTried(true)
    setBusy(true)
    void props.invites
      .name(name())
      .then((got) => {
        setBad(!got.saved)
        if (got.saved) void props.invites.refresh()
      })
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  const error = () =>
    bad()
      ? t(
          "Letters, spaces and hyphens only, up to 40 characters. Names of organisations and services are not accepted.",
        )
      : !props.info.name && (tried() || props.asked)
        ? t(
            "Add your first and last name: without them your friend cannot tell who is inviting, and the email cannot be sent.",
          )
        : undefined
  return (
    <>
      <TextField
        label={t("How to introduce you")}
        value={name()}
        onChange={setName}
        maxLength={40}
        error={error()}
        description={t(
          "Your friend sees this name on the invitation page and in the email. The email also shows the start of your address: {masked}.",
          {
            masked: props.info.ownMasked ?? "",
          },
        )}
      />
      <div class="buff-billing-actions">
        <Button
          size="normal"
          variant="neutral"
          disabled={busy() || !name().trim() || name().trim() === props.info.name}
          onClick={save}
        >
          {t("Save")}
        </Button>
      </div>
    </>
  )
}

type Said = { result: BuffInvite.SendResult | "failed"; email: string; date: string | null }

/** onNeedName — письмо просят до того, как указано имя: поле имени скажет, чего не хватает. */
export function InviteLetterForm(props: { info: BuffInvite.Info; invites: BuffInvites; onNeedName: () => void }) {
  const { t, locale } = useBuffText()
  const [email, setEmail] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [said, setSaid] = createSignal<Said>()
  const send = () => {
    if (!props.info.name) return props.onNeedName()
    const to = email().trim()
    setBusy(true)
    void props.invites
      .send(to)
      .then((got) => {
        setSaid({ ...got, email: to })
        if (got.result === "sent") {
          setEmail("")
          void props.invites.refresh()
        }
      })
      .catch(() => setSaid({ result: "failed", email: to, date: null }))
      .finally(() => setBusy(false))
  }
  const day = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "long" }) : ""
  const error = () => {
    const got = said()
    if (got?.result === "bad") return t("Check the address: it has a mistake")
    if (got?.result === "own") return t("This is your own address")
    if (got?.result === "repeat")
      return t("You already invited this address on {date}. A second email cannot be sent.", { date: day(got.date) })
    if (got?.result === "failed") return t("Could not send: the service is unreachable. Try again.")
    return undefined
  }
  return (
    <Show
      when={props.info.lettersLeft > 0 && said()?.result !== "day_limit"}
      fallback={
        <span class="buff-billing-note">{t("No more emails today. The link can be shared without an email.")}</span>
      }
    >
      <Show when={said()?.result === "sent"}>
        <span class="buff-billing-note">
          {t("Done. We will email {email} if this person is not with us yet and has not opted out of invitations.", {
            email: said()!.email,
          })}
        </span>
      </Show>
      <TextField
        label={t("Invite by email")}
        type="email"
        value={email()}
        onChange={setEmail}
        error={error()}
        description={t(
          "We send one email that names you as the inviter. No reminders. By sending, you confirm your friend does not mind getting it.",
        )}
      />
      <div class="buff-billing-actions">
        <Button
          size="normal"
          variant="neutral"
          disabled={busy() || !email().trim()}
          data-action="buff-invite-send"
          onClick={send}
        >
          {t("Send invitation")}
        </Button>
      </div>
    </Show>
  )
}

export function InviteCodeForm(props: { invites: BuffInvites }) {
  const { t } = useBuffText()
  const [code, setCode] = createSignal("")
  const [refusal, setRefusal] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const refusals: Record<Exclude<BuffInvite.CodeResult, "ok">, string> = {
    not_found: "Code not found.",
    own: "This is your own code.",
    already: "The inviter can be set only once.",
    paid: "The code can no longer be entered.",
    known_address: "This address was already in Buff — the invitation does not count.",
  }
  const enter = () => {
    const typed = BuffInvite.code(code())
    if (!typed) return setRefusal(t(refusals.not_found))
    setBusy(true)
    void props.invites
      .code(typed)
      .then((got) => {
        if (got.result === "ok") return props.invites.refresh()
        setRefusal(t(refusals[got.result]))
      })
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  return (
    <>
      <TextField
        label={t("Did somebody invite you?")}
        value={code()}
        onChange={setCode}
        error={refusal()}
        description={t("Invitation code")}
      />
      <div class="buff-billing-actions">
        <Button size="normal" variant="neutral" disabled={busy() || !code().trim()} onClick={enter}>
          {t("Enter code")}
        </Button>
      </div>
    </>
  )
}

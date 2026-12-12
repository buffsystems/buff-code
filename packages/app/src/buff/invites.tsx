import { createSignal, onMount, Show, type Accessor } from "solid-js"
import { BuffInvite } from "@opencode/schema/buff-invite"
import { useServerSDK } from "@/runtime/server/client"
import { useSettingsSurface } from "@/settings/surface"
import { useWorkspaceLocation } from "@/workspaces/location"
import { createBuffSubscription } from "./subscription"
import { useBuffText } from "./i18n"
import "./invites.css"

/**
 * «Пригласить друга» в окне (#976): подарок рядом с расходом подписки (без расхода — отмеченная
 * строка со скидкой) открывает раздел в настройках провайдеров, где живёт аккаунт Buff. Программа
 * выключена или входа нет — ничего. Сам раздел — `invite-section.tsx`.
 */

// Раздел — человека, а не каталога: одно состояние на окно.
const [known, setKnown] = createSignal<BuffInvite.Info | undefined>()

export function createBuffInvites(directory: Accessor<string | undefined>) {
  const sdk = useServerSDK()
  const rpc = sdk.api.rpc(BuffInvite.Rpc)
  const where = () => {
    const dir = directory()
    return dir ? { location: { directory: dir } } : undefined
  }
  const refresh = async () => {
    if (sdk.connection.status() !== "connected") return
    // Без входа и при сбое связи раздела нет: подарок не обещает того, чего не прочесть.
    await rpc.info(undefined, where()).then(setKnown, () => setKnown(undefined))
  }
  return {
    info: known,
    refresh,
    renew: () => rpc.renew(undefined, where()).then(setKnown),
    name: (name: string) => rpc.name({ name }, where()),
    send: (email: string) => rpc.send({ email }, where()),
    code: (code: string) => rpc.code({ code }, where()),
  }
}

export type BuffInvites = ReturnType<typeof createBuffInvites>

const GIFT =
  "M20 12v10H4V12M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"

export function GiftIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      aria-hidden="true"
    >
      <path d={GIFT} stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  )
}

/** Подарок рядом с расходом; без расхода — «Пригласить друга · −500 ₽». */
export function BuffInviteChip() {
  const { t } = useBuffText()
  const surface = useSettingsSurface()
  const location = useWorkspaceLocation()
  const invites = createBuffInvites(() => location().directory)
  const usage = createBuffSubscription(() => location().directory).usage
  onMount(() => void invites.refresh())
  const open = () => surface.open("providers")
  return (
    <Show when={invites.info()?.on ? invites.info() : undefined}>
      {(info) => (
        <Show
          when={usage()}
          fallback={
            <button type="button" class="buff-balance-chip buff-invite-row" data-action="buff-invite" onClick={open}>
              <GiftIcon />
              {t("Invite a friend")}
              <span class="buff-invite-badge">{t("−{bonus} ₽", { bonus: info().discountRub })}</span>
            </button>
          }
        >
          <button
            type="button"
            class="buff-balance-chip buff-invite-gift"
            data-action="buff-invite"
            title={t("Invite a friend")}
            aria-label={t("Invite a friend")}
            onClick={open}
          >
            <GiftIcon />
          </button>
        </Show>
      )}
    </Show>
  )
}

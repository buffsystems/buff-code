import { Show } from "solid-js"
import { BuffFirstRun } from "@opencode/schema/buff-first-run"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Icon } from "@opencode/ui/icon"
import { useIntegrations } from "@/providers/catalog/integrations"
import { useProviders } from "@/providers/catalog/providers"
import { useWorkspaceLocation } from "@/workspaces/location"
import { accountSignedIn } from "./providers"
import { openBuffSignIn } from "./sign-in"
import { useBuffText } from "./i18n"
import "./no-model.css"

/**
 * Плашка «нет модели» над полем ввода (#457): пока модели нет, отправка неактивна, а здесь
 * сказано почему и что сделать. Слова — общие с консолью (`BuffFirstRun`).
 */
export function BuffNoModelStrip() {
  const { t } = useBuffText()
  const dialog = useDialog()
  const location = useWorkspaceLocation()
  const directory = () => location().directory
  const integrations = useIntegrations(directory)
  const providers = useProviders(directory)
  // Пока не знаем — плашка не мигает.
  const missing = () =>
    providers.ready()
      ? BuffFirstRun.missing({
          own: providers.paid().length > 0,
          account: accountSignedIn(integrations.list()) !== undefined,
        })
      : undefined

  return (
    <Show when={missing()}>
      {(kind) => (
        <div class="buff-no-model" data-component="buff-no-model" data-action-kind={kind()}>
          <Icon name="outline-hexagonal-warning" class="shrink-0" />
          <span class="min-w-0 flex-1">
            {t(kind() === "connect" ? BuffFirstRun.NO_SUBSCRIPTION : BuffFirstRun.NO_MODEL)}
          </span>
          <Show when={kind() === "sign-in"}>
            <Button
              size="small"
              variant="contrast"
              data-action="buff-no-model-fix"
              onClick={() => openBuffSignIn(dialog, directory())}
            >
              {t("Sign in to Buff")}
            </Button>
          </Show>
        </div>
      )}
    </Show>
  )
}

// Nothing to answer with, over the composer (#457, #1238): not signed in and no provider of one's
// own (#562) — a quiet offer to sign in to Buff, which opens nothing by itself and, once closed,
// stays closed; signed in without an active subscription (#966) — a line that says so. A model of
// one's own provider is a model: then nothing is said. The session composer and the draft mount it.

import { Button, SignInOffer } from "@buff/ui/react"
import { accountSignedIn } from "@opencode/app/react-reuse/buff-providers"
import { BuffFirstRun } from "@opencode/schema/buff-first-run"
import { TriangleAlert } from "lucide-react"
import type { Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { useI18n } from "../../i18n/provider"
import { useProviderCatalog } from "../../providers/catalog/use-catalog"
import { openBuffSignIn, openConnectProvider } from "../../providers/connect/open"
import { useStore } from "../../react/use-store"
import { closeOffer, offerClosed } from "./offer"
import "../bar.css"

export function BuffNoModelStrip(props: { server: Server; directory: string }) {
  const i18n = useI18n()
  const dialog = useDialog()
  const catalog = useProviderCatalog(props.server, props.directory)
  const closed = useStore(offerClosed, (value) => value)
  // Unknown yet: neither flashes while loading.
  const missing =
    catalog.ready && catalog.integrationsReady
      ? BuffFirstRun.missing({
          own: catalog.paid.length > 0,
          account: accountSignedIn(catalog.integrations) !== undefined,
        })
      : undefined
  const at = { server: props.server, directory: props.directory }
  if (missing === "connect")
    return (
      <div className="buff-bar" data-component="buff-no-model" data-tone="warning">
        <TriangleAlert aria-hidden className="buff-bar__icon" />
        <span className="buff-bar__text">{i18n.buff.t(BuffFirstRun.NO_SUBSCRIPTION)}</span>
        <Button
          size="sm"
          variant="ghost"
          data-action="buff-no-model-connect"
          onClick={() => openConnectProvider(dialog, at)}
        >
          {i18n.t("command.provider.connect")}
        </Button>
      </div>
    )
  if (missing !== "sign-in" || closed) return null
  return (
    <SignInOffer
      onSignIn={() => openBuffSignIn(dialog, at)}
      onOwnProvider={() => openConnectProvider(dialog, at)}
      onClose={closeOffer}
    />
  )
}

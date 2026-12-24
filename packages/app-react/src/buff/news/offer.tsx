// The offer of letters about features (#978), over a new chat: a card that opens nothing by itself and,
// once closed or answered, does not come back — the machine remembers. It waits for the offer to sign
// in to go first. The settings page keeps the subscription.

import { IconButton } from "@buff/ui/react"
import { accountSignedIn } from "@opencode/app/react-reuse/buff-providers"
import { BuffFirstRun } from "@opencode/schema/buff-first-run"
import { BuffNews } from "@opencode/schema/buff-news"
import { Mail, X } from "lucide-react"
import { useEffect, useState } from "react"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { useProviderCatalog } from "../../providers/catalog/use-catalog"
import { useConnection } from "../../react/core"
import { useStore } from "../../react/use-store"
import { offerClosed } from "../no-model/offer"
import { newsRpc, NewsSubscribe } from "./subscribe"

export function NewsOffer(props: { server: Server; directory: string }) {
  const catalog = useProviderCatalog(props.server, props.directory)
  const closed = useStore(offerClosed, (value) => value)
  if (!catalog.ready || !catalog.integrationsReady) return null
  const missing = BuffFirstRun.missing({
    own: catalog.paid.length > 0,
    account: accountSignedIn(catalog.integrations) !== undefined,
  })
  if (missing === "sign-in" && !closed) return null
  return <NewsCard server={props.server} />
}

export function NewsCard(props: { server: Server }) {
  const { server } = props
  const t = useI18n().buff.t
  const connected = useConnection(server).status === "connected"
  const [offer, setOffer] = useState<BuffNews.Offer>()
  const [asked, setAsked] = useState<{ result: "sent" | "recent"; email: string }>()

  useEffect(() => {
    if (!connected) return
    const stop = new AbortController()
    // A machine that does not answer offers nothing: the person asked for nothing.
    const load = () =>
      void newsRpc(server)
        .offer(undefined)
        .then((next) => !stop.signal.aborted && setOffer(next))
        .catch(() => undefined)
    newsRpc(server).events.on("changed", load, { signal: stop.signal })
    load()
    return () => stop.abort()
  }, [connected, server])

  if (!offer || (!offer.show && !asked)) return null
  const close = () => {
    setAsked(undefined)
    setOffer({ ...offer, show: false })
    void newsRpc(server)
      .close(undefined)
      .catch(() => undefined)
  }
  return (
    <section className="buff-news" data-component="buff-news-offer" aria-label={t(BuffNews.WORDS.title)}>
      <Mail aria-hidden className="buff-news__icon" />
      <div className="buff-news__body">
        <div className="buff-news__title">{t(BuffNews.WORDS.title)}</div>
        {asked ? (
          <div role="status" className="buff-news__note">
            {t(BuffNews.answered(asked.result), { email: asked.email })}
          </div>
        ) : (
          <>
            <div className="buff-news__note">{t(BuffNews.WORDS.text)}</div>
            <NewsSubscribe
              server={server}
              suggest={offer.suggest}
              policy={offer.policy}
              onAsked={(result, email) => setAsked({ result, email })}
            />
          </>
        )}
      </div>
      <IconButton
        icon={X}
        size="xs"
        className="buff-news__close"
        data-action="news-close"
        aria-label={t(BuffNews.WORDS.close)}
        onClick={close}
      />
    </section>
  )
}

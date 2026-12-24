// Subscribing an address to the letters about features (#978): the field, what is agreed to, and what
// the service said — the same in the card over a new chat and in the settings.

import { Button, Input } from "@buff/ui/react"
import { BuffNews } from "@opencode/schema/buff-news"
import { useState, type FormEvent } from "react"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { usePlatform } from "../../platform/context"
import "./news.css"

export const newsRpc = (server: Server) => server.api().rpc(BuffNews.Rpc)

export const newsFailure = (cause: unknown): string =>
  typeof cause === "object" && cause && "message" in cause && typeof cause.message === "string" && cause.message
    ? cause.message
    : "The Buff Code service did not answer."

export function NewsSubscribe(props: {
  server: Server
  suggest: string | null
  policy: string
  onAsked: (result: "sent" | "recent", email: string) => void
}) {
  const i18n = useI18n()
  const t = i18n.buff.t
  const platform = usePlatform()
  const [email, setEmail] = useState(props.suggest ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      const { result } = await newsRpc(props.server).ask({ email, source: "window" })
      if (result === "sent" || result === "recent") return props.onAsked(result, email.trim())
      setError(BuffNews.answered(result))
    } catch (cause) {
      setError(newsFailure(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="buff-news__form" noValidate onSubmit={(event) => void submit(event)}>
      <div className="buff-news__field">
        <Input
          type="email"
          autoComplete="email"
          aria-label={t("Your email")}
          placeholder={t("Your email")}
          value={email}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          onChange={(event) => setEmail(event.currentTarget.value)}
        />
        <Button type="submit" variant="outline" loading={busy} disabled={!email.trim()} data-action="news-subscribe">
          {t(BuffNews.WORDS.subscribe)}
        </Button>
      </div>
      {error && (
        <div role="alert" className="buff-news__error">
          {t(error)}
        </div>
      )}
      <div className="buff-news__note">
        {t(BuffNews.WORDS.consent)}{" "}
        <button type="button" className="buff-news__link" onClick={() => platform.openExternal(props.policy)}>
          {t(BuffNews.WORDS.policy)}
        </button>
      </div>
    </form>
  )
}

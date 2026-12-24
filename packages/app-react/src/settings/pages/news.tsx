// «Settings → Letters about features» (#978): subscribe an address, see whether the letters go to it,
// leave and come back. The state is the service's; the button in the letter is pressed elsewhere, so
// the page asks again when the person returns to the window.

import { Button, Callout, Panel } from "@buff/ui/react"
import { BuffNews } from "@opencode/schema/buff-news"
import { useCallback, useEffect, useState } from "react"
import { newsFailure, newsRpc, NewsSubscribe } from "../../buff/news/subscribe"
import { useI18n } from "../../i18n/provider"
import { SettingsBody, SettingsHeader } from "../kit"
import { useSettingsScope } from "../scope"

const { WORDS } = BuffNews

export function SettingsNews() {
  const { server } = useSettingsScope()
  const t = useI18n().buff.t
  const [status, setStatus] = useState<BuffNews.Status>()
  const [error, setError] = useState<string>()
  const [asked, setAsked] = useState<{ result: "sent" | "recent"; email: string }>()
  const [another, setAnother] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setStatus(await newsRpc(server).status(undefined))
      setError(undefined)
    } catch (cause) {
      setError(newsFailure(cause))
    }
  }, [server])

  useEffect(() => {
    const stop = new AbortController()
    const reload = () => void load()
    newsRpc(server).events.on("changed", reload, { signal: stop.signal })
    window.addEventListener("focus", reload, { signal: stop.signal })
    reload()
    return () => stop.abort()
  }, [load, server])

  const act = async (call: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await call()
      await load()
    } catch (cause) {
      setError(newsFailure(cause))
    } finally {
      setBusy(false)
    }
  }
  const again = (email: string) =>
    act(async () => {
      const { result } = await newsRpc(server).ask({ email, source: "window" })
      if (result === "sent" || result === "recent") setAsked({ result, email })
      else setError(BuffNews.answered(result))
    })
  const turn = (on: boolean) => act(() => newsRpc(server).switch({ on }))

  const state = status?.state
  const email = status?.email ?? ""
  const line = status && BuffNews.said(status)
  const form = status?.open && (state === "none" || state === "undelivered" || another)
  return (
    <>
      <SettingsHeader title={t(WORDS.settings)} description={t(WORDS.text)} />
      <SettingsBody sectioned>
        {error && <Callout tone="crit" role="alert">{t(error)}</Callout>}
        {status && (
          <Panel className="buff-news-settings" data-component="buff-news-settings" data-state={state}>
            {line && (
              <div role="status">
                {state === "pending" && asked?.email === email
                  ? t(BuffNews.answered(asked.result), { email })
                  : t(line, { email })}
              </div>
            )}
            {form && (
              <NewsSubscribe
                server={server}
                suggest={state === "none" ? status.suggest : null}
                policy={status.policy}
                onAsked={(result, to) => {
                  setAsked({ result, email: to })
                  setAnother(false)
                  void load()
                }}
              />
            )}
            {!form && (
              <div className="buff-news__field">
                {state === "pending" && (
                  <Button variant="outline" loading={busy} data-action="news-again" onClick={() => void again(email)}>
                    {t(WORDS.again)}
                  </Button>
                )}
                {(state === "pending" || state === "active") && (
                  <Button variant="outline" disabled={busy} data-action="news-other" onClick={() => setAnother(true)}>
                    {t(WORDS.other)}
                  </Button>
                )}
                {state === "active" && (
                  <Button variant="outline" disabled={busy} data-action="news-off" onClick={() => void turn(false)}>
                    {t(WORDS.unsubscribe)}
                  </Button>
                )}
                {state === "off" && (
                  <Button variant="outline" loading={busy} data-action="news-on" onClick={() => void turn(true)}>
                    {t(WORDS.resume)}
                  </Button>
                )}
              </div>
            )}
          </Panel>
        )}
      </SettingsBody>
    </>
  )
}

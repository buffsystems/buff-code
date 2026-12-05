// The head of an automation's run over its chat (#1100): which automation and which run, the runs
// before and after it, all of them — and what the run was refused while nobody was there to
// answer. A chat of no run has none.

import { RunCard } from "@buff/ui/react"
import { runWords } from "@buff/ui/sidebar"
import { BuffAutomation } from "@opencode/schema/buff-automation"
import { BuffSchedule } from "@opencode/schema/buff-schedule"
import { useQuery } from "@tanstack/react-query"
import { useOpenSession } from "../buff/page"
import type { Server } from "../core/servers"
import { useI18n } from "../i18n/provider"
import { useServerData } from "../react/core"
import { useNavigate } from "../router/router"
import { useAutomations } from "../shell/sessions/automations"
import { deniedWords, runHead } from "./run-head-model"

export function RunHead(props: { server: Server; sessionID: string }) {
  const run = useServerData(props.server, (state) =>
    BuffAutomation.runMark(state.session.info[props.sessionID]?.metadata),
  )
  return run ? <Head {...props} run={run} /> : null
}

function Head(props: { server: Server; sessionID: string; run: BuffAutomation.RunMark }) {
  const i18n = useI18n()
  const { t, n } = i18n.buff
  const navigate = useNavigate()
  const openSession = useOpenSession()
  const created = useServerData(props.server, (state) => state.session.info[props.sessionID]?.time.created ?? 0)
  const automations = useAutomations(props.server)
  const history = useQuery({
    queryKey: ["buff-automation-runs", props.server.key, props.run.automation],
    queryFn: () =>
      props.server
        .api()
        .rpc(BuffAutomation.Rpc)
        .runs({ id: props.run.automation })
        .then((result) => result.runs),
    retry: false,
  })
  const head = runHead(history.data ?? [], props.sessionID)
  const automation = automations?.find((item) => item.id === props.run.automation)
  // Gone from a list that came: deleted — its history is gone too.
  const deleted = !!automations && !automation
  const when = runWords(head?.started ?? created, Date.now(), i18n.locale === "ru" ? "ru" : "en")
  const note = deleted
    ? t("automation deleted")
    : automation?.paused
      ? t("paused")
      : automation && BuffSchedule.summary(automation.schedule, t, n)
  const denied = (head?.denied ?? []).map((item) => deniedWords(item, t))
  const open = (session: string) => openSession(props.server, session)
  return (
    <RunCard
      eyebrow={t("Automation")}
      title={automation?.title ?? props.run.title}
      facts={[t("Run {when}", { when }), note].filter(Boolean).join(" · ")}
      {...(head?.previous ? { onPrevious: () => open(head.previous!) } : {})}
      {...(head?.next ? { onNext: () => open(head.next!) } : {})}
      previousLabel={t("Previous run")}
      nextLabel={t("Next run")}
      {...(!deleted
        ? { onAllRuns: () => navigate(`/automations?history=${encodeURIComponent(props.run.automation)}`) }
        : {})}
      allRunsLabel={t("All runs")}
      denied={denied}
      deniedLabel={t("Refused while you were away: {count}", { count: denied.length })}
    />
  )
}

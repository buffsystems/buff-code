// The Scheduled section of Recents (#1031, like Claude Code): the machine's automations, each with
// its schedule; a row opens the last run's chat, or the automations page before the first run.

import { BuffAutomation } from "@opencode/schema/buff-automation"
import { BuffSchedule } from "@opencode/schema/buff-schedule"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { useQuery } from "@tanstack/react-query"
import { AlarmClock } from "lucide-react"
import { useEffect, useState } from "react"
import { useOpenSession } from "../../buff/page"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { useNavigate } from "../../router/router"
import { scheduledRows } from "./scheduled-rows"
import { SessionStatusIcon } from "./status-icon"

const REFRESH_MS = 60_000

export function ScheduledSection(props: { server: Server }) {
  const i18n = useI18n()
  const { t, n } = i18n.buff
  const navigate = useNavigate()
  const openSession = useOpenSession()
  const [open, setOpen] = useState(true)
  const list = useQuery({
    queryKey: ["buff-automations", props.server.key],
    queryFn: () =>
      props.server
        .api()
        .rpc(BuffAutomation.Rpc)
        .list({})
        .then((result) => result.automations),
    refetchInterval: REFRESH_MS,
  })
  const refetch = list.refetch
  // A run starts and ends as a chat's turn: its mark follows without waiting for the next read.
  useEffect(
    () =>
      props.server.event.listen((event) => {
        if (event.type.startsWith("session.execution.")) void refetch()
      }),
    [props.server, refetch],
  )
  const rows = scheduledRows(list.data ?? [])
  if (rows.length === 0) return null
  return (
    <div data-section="scheduled" className="flex flex-col gap-0.5">
      <button
        type="button"
        data-action="buff-sessions-scheduled-toggle"
        aria-expanded={open}
        className="ui-eyebrow px-1.5 text-start"
        onClick={() => setOpen(!open)}
      >
        {t("Scheduled")}
      </button>
      {open &&
        rows.map(({ automation, status }) => {
          const session = automation.last?.session
          const when = automation.paused ? t("Paused") : BuffSchedule.summary(automation.schedule, t, n)
          return (
            <button
              key={automation.id}
              type="button"
              data-component="buff-scheduled-row"
              data-automation={automation.id}
              data-paused={automation.paused}
              title={`${automation.title} — ${when}`}
              className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-start hover:bg-accent data-[paused=true]:opacity-60"
              onClick={() => (session ? openSession(props.server, session) : navigate("/automations"))}
            >
              {status ? (
                <SessionStatusIcon status={BuffSessionMarks.status({ [status]: true })} />
              ) : (
                <span className="inline-flex size-4 shrink-0 items-center justify-center">
                  <AlarmClock aria-hidden className="size-3.5 text-muted-foreground" />
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-[13px] leading-4">{automation.title}</span>
              <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{when}</span>
            </button>
          )
        })}
    </div>
  )
}

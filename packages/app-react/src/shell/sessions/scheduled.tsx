// The Scheduled section of Recents (#1031, like Claude Code): the machine's automations, each with
// its schedule; a row opens the last run's chat, or the automations page before the first run.

import { ChatRow, SidebarDate } from "@buff/ui/react"
import type { ChatState } from "@buff/ui/sidebar"
import { BuffAutomation } from "@opencode/schema/buff-automation"
import { BuffSchedule } from "@opencode/schema/buff-schedule"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { useQuery } from "@tanstack/react-query"
import { AlarmClock } from "lucide-react"
import { useEffect } from "react"
import { useOpenSession } from "../../buff/page"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { useNavigate } from "../../router/router"
import { scheduledRows } from "./scheduled-rows"

const REFRESH_MS = 60_000

export function ScheduledSection(props: { server: Server }) {
  const i18n = useI18n()
  const { t, n } = i18n.buff
  const navigate = useNavigate()
  const openSession = useOpenSession()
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
    // #1066: the same rows as the chats' — the last run's state as the shared icon, the schedule
    // under the name.
    <div data-section="scheduled" role="group" aria-label={t("Scheduled")} className="ui-side-group__body">
      <SidebarDate>{t("Scheduled")}</SidebarDate>
      {rows.map(({ automation, status }) => {
        const session = automation.last?.session
        const when = automation.paused ? t("Paused") : BuffSchedule.summary(automation.schedule, t, n)
        const mark = status ? BuffSessionMarks.status({ [status]: true }) : undefined
        const state = mark ? STATE[mark.kind] : undefined
        return (
          <ChatRow
            key={automation.id}
            data-component="buff-scheduled-row"
            data-automation={automation.id}
            data-paused={automation.paused}
            title={automation.title}
            hint={when}
            {...(state && state !== "done" && mark
              ? { state, stateLabel: t(mark.label) }
              : { mark: <AlarmClock aria-hidden /> })}
          >
            <button
              type="button"
              onClick={() => (session ? openSession(props.server, session) : navigate("/automations"))}
            />
          </ChatRow>
        )
      })}
    </div>
  )
}

/** A run's state as the shared icon shows it. */
const STATE: Record<BuffSessionMarks.StatusKind, ChatState> = {
  running: "running",
  permission: "waiting",
  question: "waiting",
  failed: "error",
  unread: "unread",
  stopped: "done",
  done: "done",
}

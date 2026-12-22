// An automation's runs as one row of the window's chats (#1100): the row opens the newest run, the
// chevron unfolds the runs by when they started, then «All runs» — the automation's history. A
// paused or deleted automation keeps its row and says so.

import { ChatRow, RunGroupRow } from "@buff/ui/react"
import { changedWords, runWords } from "@buff/ui/sidebar"
import type { SessionInfo } from "@opencode/client/promise"
import { History } from "lucide-react"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { useServerData } from "../../react/core"
import { shallowEqual } from "../../react/use-store"
import { useNavigate } from "../../router/router"
import { useShellSettings } from "../settings-context"
import { useFolded } from "../folded"
import { runNote, useAutomations, type RunNote } from "./automations"
import type { Row } from "./rows"
import type { Runs } from "./runs"
import { useBackgroundChats } from "./background-chats"
import { rowState } from "./row-state"
import { sessionStatus, STATE } from "./status"

/** What the runs' rows need: what the automations' list says of them, and which are unfolded. */
export type RunsView = {
  note: (automation: string) => RunNote | undefined
  open: ReadonlySet<string>
  toggle: (automation: string) => void
}

export function useRunsView(server: Server): RunsView {
  const automations = useAutomations(server)
  // Kept as the folds are; the set holds the unfolded ones — a group starts folded.
  const [open, toggle] = useFolded("runs-open")
  return { note: (automation) => runNote(automations, automation), open, toggle }
}

function useRunState(server: Server, row: Row, current: boolean) {
  const autoApprove = useShellSettings((settings) => settings.autoApprove)
  const background = useBackgroundChats(server).waits.has(row.id)
  return useServerData(
    server,
    (state) => sessionStatus(state, state.session.info[row.id] ?? row.session, autoApprove, current, background),
    shallowEqual,
  )
}

export function RunsRow(props: {
  group: Runs<Row>
  server: Server
  view: RunsView
  current?: string
  onOpen: (session: SessionInfo) => void
}) {
  const note = props.view.note(props.group.id)
  const i18n = useI18n()
  const t = i18n.buff.t
  const words = i18n.locale === "ru" ? "ru" : "en"
  const navigate = useNavigate()
  const [newest] = props.group.runs
  const status = useRunState(props.server, newest!, newest?.id === props.current)
  const { counts } = useBackgroundChats(props.server)
  const held = props.group.runs.reduce((sum, run) => sum + (counts.get(run.id) ?? 0), 0)
  if (!newest) return null
  const state = status ? STATE[status.kind] : undefined
  return (
    <RunGroupRow
      title={props.group.title}
      hint={[
        t("Runs: {count}", { count: props.group.runs.length }),
        note && t(note === "deleted" ? "automation deleted" : note),
      ]
        .filter(Boolean)
        .join(" · ")}
      {...(state ? { state } : {})}
      {...(state && state !== "done" && status ? { stateLabel: t(status.label) } : {})}
      time={changedWords(newest.updated, Date.now(), words)}
      backgroundTasks={held}
      current={newest.id === props.current}
      open={props.view.open.has(props.group.id)}
      onOpenChange={() => props.view.toggle(props.group.id)}
      toggleLabel={t("Runs: {name}", { name: props.group.title })}
      runs={
        <>
          {props.group.runs.map((row) => (
            <RunLine
              key={row.id}
              row={row}
              server={props.server}
              current={row.id === props.current}
              onOpen={props.onOpen}
            />
          ))}
          {note !== "deleted" && (
            <ChatRow title={t("All runs")} mark={<History aria-hidden />}>
              <button
                type="button"
                onClick={() => navigate(`/automations?history=${encodeURIComponent(props.group.id)}`)}
              />
            </ChatRow>
          )}
        </>
      }
    >
      <button type="button" data-component="buff-runs-row" onClick={() => props.onOpen(newest.session)} />
    </RunGroupRow>
  )
}

function RunLine(props: { row: Row; server: Server; current: boolean; onOpen: (session: SessionInfo) => void }) {
  const i18n = useI18n()
  const status = useRunState(props.server, props.row, props.current)
  const held = useBackgroundChats(props.server).counts.get(props.row.id) ?? 0
  return (
    <ChatRow
      data-session={props.row.id}
      title={runWords(props.row.session.time.created, Date.now(), i18n.locale === "ru" ? "ru" : "en")}
      current={props.current}
      {...rowState(status, i18n.buff.t)}
      backgroundTasks={held}
    >
      <button type="button" onClick={() => props.onOpen(props.row.session)} />
    </ChatRow>
  )
}

// Every session of the server beside the work (#584, Buff #452), Recents (#922, #1031 — like Claude
// Code): every chat of the machine, whoever started it (the window, the console, the phone, outside
// projects), pinned and groups first, then one list by the last change; each row with its state as a
// mark before the title and its time. A row's menu pins, renames, files into a group and archives;
// the archive restores. Marks are the core's. The field-shaped button on top opens the chat search
// (#1032): titles, projects and what was said — it used to be a small box filtering this column.

import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Field,
  IconButton,
  Input,
} from "@buff/ui/react"
import { loadHomeSessionIndex, mergeHomeSessionIndex } from "@opencode/app/react-reuse/home-session-index"
import { sessionLabel } from "@opencode/app/react-reuse/session-title"
import { BuffMobile } from "@opencode/schema/buff-mobile"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import type { SessionInfo } from "@opencode/client/promise"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { formatServerError } from "@opencode/app/react-reuse/server-errors"
import { followDeletions } from "./deletions"
import { lastMessageLabel, sessionRows, unviewed, type Row } from "./rows"
import { sessionStatus } from "./status"
import { followUnknown } from "./live"
import { ScheduledSection } from "./scheduled"
import { SessionStatusIcon } from "./status-icon"
import { followSetupOpened, openSetupSession } from "./setup"
import { ChatSearchButton } from "./chat-search"
import { Plus, Smartphone } from "lucide-react"
import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { serverKey, type Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { useSessionMarks } from "../../home/marks"
import { useI18n } from "../../i18n/provider"
import { useConnection, useServerData, useServers } from "../../react/core"
import { shallowEqual } from "../../react/use-store"
import { ContextMenu } from "../menu/context-menu"
import { showToast } from "../notifications/toast"
import { useShellSettings } from "../settings-context"
import { useServerByKey } from "../server-data"
import { useCurrentTab, useTabs } from "../tabs/provider"
import { tabServer } from "../tabs/tabs"

/** The server the sessions column shows: the current tab's, else the first one. */
export function useSessionsServer() {
  const current = useCurrentTab()
  const first = useServers()[0]
  return useServerByKey(current?.server ?? (first ? serverKey(first) : undefined))
}

export function BuffSessionList() {
  const current = useCurrentTab()
  const server = useSessionsServer()
  if (!server) return null
  return (
    <ServerSessionList
      key={server.key}
      server={server}
      current={current?.type === "session" ? current.sessionId : undefined}
    />
  )
}

function ServerSessionList(props: { server: Server; current?: string }) {
  const i18n = useI18n()
  const connected = useConnection(props.server).status === "connected"
  const marks = useSessionMarks(props.server)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const index = useQuery({
    queryKey: ["home-sessions", props.server.key],
    enabled: connected,
    queryFn: ({ signal }) =>
      loadHomeSessionIndex((input, options) => props.server.api().session.list(input, options), signal).catch(
        () => [] as SessionInfo[],
      ),
    retry: false,
    staleTime: 30_000,
  })
  const client = useQueryClient()
  useEffect(
    () => followDeletions(props.server.event, client, ["home-sessions", props.server.key]),
    [props.server, client],
  )
  // #1031: a chat known only from the index joins the live data on its first event, so its state follows.
  useEffect(() => followUnknown(props.server.event, props.server.data), [props.server])
  const live = useServerData(props.server, (state) => state.session.info)
  const rows = useMemo(
    () =>
      sessionRows(mergeHomeSessionIndex(index.data ?? [], Object.values(live)), (session) =>
        sessionLabel(session, i18n.buff.t),
      ),
    [index.data, live, i18n],
  )
  useMarkViewed(props.server, props.current ? live[props.current] : undefined)
  const sections = BuffSessionMarks.sections(rows, marks, Date.now(), "", true)
  // #1031: Scheduled sits under the pinned (and the setup section), above the groups and the recent.
  const scheduledAt = sections.filter((section) => section.kind === "setup" || section.kind === "pinned").length
  const archived = BuffSessionMarks.archive(rows, marks)
  const openSession = useOpenSession(props.server)
  const latest = useRef({ refresh: index.refetch, show: openSession })
  latest.current = { refresh: index.refetch, show: openSession }
  // #860: a setup session the model opened from a session of this window shows as a tab.
  useEffect(() => {
    if (!connected) return
    const stop = new AbortController()
    void followSetupOpened(props.server.api(), {
      signal: stop.signal,
      known: (sessionID) => !!props.server.data.state.get().session.info[sessionID],
      refresh: () => void latest.current.refresh(),
      show: (session) => latest.current.show(session),
    }).catch(() => undefined)
    return () => stop.abort()
  }, [connected, props.server])
  return (
    <div data-component="buff-sessions" className="mt-4 flex min-h-0 flex-1 flex-col gap-2">
      <div data-action="buff-search-open" className="flex shrink-0 flex-col gap-1.5 px-1">
        <ChatSearchButton server={props.server} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pe-1">
        {sections.map((section, at) => (
          <Fragment key={section.key}>
            {at === scheduledAt && <ScheduledSection server={props.server} />}
            <div data-section={section.key} className="flex flex-col gap-0.5">
              <SectionTitle section={section} server={props.server} onOpen={openSession} />
              {section.items.length === 0 ? (
                <span className="ui-note px-1.5 text-xs">
                  {section.kind === "setup"
                    ? i18n.buff.t("Nothing connected yet — press + and ask to connect something.")
                    : i18n.buff.t("Empty — add a chat from its menu.")}
                </span>
              ) : (
                section.items.map((row) => (
                  <SessionRow
                    key={row.id}
                    row={row}
                    server={props.server}
                    marks={marks}
                    current={row.id === props.current}
                  />
                ))
              )}
            </div>
          </Fragment>
        ))}
        {scheduledAt === sections.length && <ScheduledSection server={props.server} />}
        {sections.length === 0 && <span className="ui-note px-1.5 text-xs">{i18n.buff.t("No chats yet.")}</span>}
        {archived.length > 0 && (
          <div data-section="archive" className="flex flex-col gap-0.5">
            <button
              type="button"
              data-action="buff-sessions-archive-toggle"
              aria-expanded={archiveOpen}
              className="ui-eyebrow px-1.5 text-start"
              onClick={() => setArchiveOpen(!archiveOpen)}
            >
              {archiveOpen ? "▾" : "▸"} {i18n.buff.t("Archive · {count}", { count: archived.length })}
            </button>
            {archiveOpen &&
              archived.map((row) => (
                <SessionRow key={row.id} row={row} server={props.server} marks={marks} current={false} archived />
              ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** The chat on screen: its last turn counts as read (#1031) — every client sees the mark go. */
function useMarkViewed(server: Server, session: SessionInfo | undefined) {
  const idle = session ? unviewed(session) : undefined
  const id = session?.id
  useEffect(() => {
    if (!id || idle === undefined) return
    void server
      .api()
      .session.view({ sessionID: id, idle })
      .catch(() => undefined)
  }, [server, id, idle])
}

function useMarkChange(server: Server) {
  const i18n = useI18n()
  const client = useQueryClient()
  return (change: BuffSessionMarks.Change) =>
    server
      .api()
      .rpc(BuffSessionMarks.Rpc)
      .change(change)
      .then(
        (next) => client.setQueryData(["session-marks", server.key], next),
        (error: unknown) =>
          showToast({
            title: i18n.buff.t("Chats"),
            description: i18n.buff.t(error instanceof Error ? error.message : "Could not save."),
          }),
      )
}

/** Show a session as a tab of its server. */
function useOpenSession(server: Server) {
  const tabs = useTabs()
  return (session: SessionInfo) => {
    server.data.session.remember(session)
    tabs.select(tabs.addSessionTab({ server: tabServer(server.key), sessionId: session.id }))
  }
}

function SessionRow(props: {
  row: Row
  server: Server
  marks: BuffSessionMarks.State
  current: boolean
  archived?: boolean
}) {
  const i18n = useI18n()
  const dialog = useDialog()
  const openSession = useOpenSession(props.server)
  const change = useMarkChange(props.server)
  const autoApprove = useShellSettings((settings) => settings.autoApprove)
  const id = props.row.id
  const status = useServerData(
    props.server,
    (state) =>
      props.archived
        ? undefined
        : sessionStatus(state, state.session.info[id] ?? props.row.session, autoApprove, props.current),
    shallowEqual,
  )
  // Buff (#640): a session started on a phone is marked with it.
  const phone = BuffMobile.phoneOrigin(props.row.session.metadata)
  const pinned = props.marks.pinned.includes(id)
  const group = props.marks.membership[id]
  const open = () => openSession(props.row.session)
  const rename = (title: string) =>
    props.server
      .api()
      .session.update({ sessionID: id, title })
      .then(
        () => props.server.data.session.remember({ ...props.row.session, title }),
        (error: unknown) =>
          showToast({
            title: i18n.buff.t("Chats"),
            description: error instanceof Error ? error.message : i18n.buff.t("Could not rename."),
          }),
      )
  const ask = (
    input: { title: string; name: string; color?: BuffSessionMarks.Color },
    save: (name: string, color: BuffSessionMarks.Color) => void,
  ) => dialog.show((close) => <NameDialog {...input} onClose={close} onSave={save} />)
  return (
    <ContextMenu
      content={
        props.archived ? (
          <DropdownMenuItem
            data-action="buff-sessions-restore"
            onSelect={() => void change({ type: "archive", sessionID: id, on: false })}
          >
            {i18n.buff.t("Restore from archive")}
          </DropdownMenuItem>
        ) : (
          <>
            <DropdownMenuItem
              data-action="buff-sessions-pin"
              onSelect={() => void change({ type: "pin", sessionID: id, on: !pinned })}
            >
              {pinned ? i18n.buff.t("Unpin") : i18n.buff.t("Pin")}
            </DropdownMenuItem>
            <DropdownMenuItem
              data-action="buff-sessions-rename"
              onSelect={() =>
                ask({ title: i18n.buff.t("Rename chat"), name: props.row.title }, (name) => void rename(name))
              }
            >
              {i18n.buff.t("Rename")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {props.marks.groups
              .filter((item) => item.id !== group)
              .map((item) => (
                <DropdownMenuItem
                  key={item.id}
                  onSelect={() => void change({ type: "group.assign", sessionID: id, groupID: item.id })}
                >
                  {i18n.buff.t("To group «{name}»", { name: item.name })}
                </DropdownMenuItem>
              ))}
            <DropdownMenuItem
              data-action="buff-sessions-new-group"
              onSelect={() =>
                ask({ title: i18n.buff.t("New group"), name: "", color: "blue" }, (name, color) => {
                  const groupID = `g${Date.now().toString(36)}`
                  void change({ type: "group.save", group: { id: groupID, name, color } }).then(() =>
                    change({ type: "group.assign", sessionID: id, groupID }),
                  )
                })
              }
            >
              {i18n.buff.t("To a new group…")}
            </DropdownMenuItem>
            {group && (
              <DropdownMenuItem onSelect={() => void change({ type: "group.assign", sessionID: id })}>
                {i18n.buff.t("Remove from group")}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-action="buff-sessions-archive"
              onSelect={() => void change({ type: "archive", sessionID: id, on: true })}
            >
              {i18n.buff.t("Archive")}
            </DropdownMenuItem>
          </>
        )
      }
    >
      {(trigger) => (
        <button
          {...trigger}
          type="button"
          data-component="buff-sessions-row"
          data-session={id}
          data-current={props.current}
          data-status={status?.kind}
          title={status ? i18n.buff.t(status.label) : undefined}
          className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-start hover:bg-accent data-[current=true]:bg-accent"
          onClick={open}
        >
          <SessionStatusIcon status={status} />
          <span className="min-w-0 flex-1 truncate text-[13px] leading-4">{props.row.title}</span>
          {phone && (
            <span
              data-origin="phone"
              title={i18n.buff.t("Started on the phone") + (phone.device ? ` · ${phone.device}` : "")}
              className="shrink-0 text-muted-foreground"
            >
              <Smartphone size={11} aria-hidden />
            </span>
          )}
          <span className="shrink-0 text-xs text-muted-foreground">
            {lastMessageLabel(props.row.updated, Date.now(), i18n.intl)}
          </span>
        </button>
      )}
    </ContextMenu>
  )
}

function SectionTitle(props: {
  section: BuffSessionMarks.Section<Row>
  server: Server
  onOpen: (session: SessionInfo) => void
}) {
  const i18n = useI18n()
  const dialog = useDialog()
  const change = useMarkChange(props.server)
  const group = props.section.group
  if (props.section.kind === "setup") return <SetupTitle server={props.server} onOpen={props.onOpen} />
  if (!group) return <span className="ui-eyebrow px-1.5">{i18n.buff.t(props.section.title)}</span>
  return (
    <ContextMenu
      content={
        <>
          <DropdownMenuItem
            onSelect={() =>
              dialog.show((close) => (
                <NameDialog
                  title={i18n.buff.t("Group")}
                  name={group.name}
                  color={group.color}
                  onClose={close}
                  onSave={(name, color) => void change({ type: "group.save", group: { id: group.id, name, color } })}
                />
              ))
            }
          >
            {i18n.buff.t("Edit group")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void change({ type: "group.remove", groupID: group.id })}>
            {i18n.buff.t("Delete group — chats stay")}
          </DropdownMenuItem>
        </>
      }
    >
      {(trigger) => (
        <span {...trigger} data-component="buff-sessions-group" className="ui-eyebrow flex items-center gap-1.5 px-1.5">
          <span
            data-color={group.color}
            className="size-2 rounded-full"
            style={{ background: `var(--${group.color}, currentColor)` }}
          />
          {group.name}
        </span>
      )}
    </ContextMenu>
  )
}

/** The Setup section's heading (#775/#860): its «+» opens a new setup session. */
function SetupTitle(props: { server: Server; onOpen: (session: SessionInfo) => void }) {
  const i18n = useI18n()
  const t = i18n.buff.t
  const add = () =>
    openSetupSession(props.server.api(), props.onOpen).catch((error: unknown) =>
      showToast({ title: t("Self-setup"), description: formatServerError(error, undefined, t("Could not open.")) }),
    )
  return (
    <span data-component="buff-sessions-setup" className="ui-eyebrow flex items-center justify-between px-1.5">
      {t("Self-setup")}
      <IconButton
        data-action="buff-setup-new"
        icon={Plus}
        size="xs"
        title={t("New self-setup")}
        aria-label={t("New self-setup")}
        onClick={() => void add()}
      />
    </span>
  )
}

const COLOR_LABEL: Record<BuffSessionMarks.Color, string> = {
  blue: "Blue",
  green: "Green",
  orange: "Orange",
  red: "Red",
  purple: "Purple",
  gray: "Gray",
}

/** One field: a session's or a group's name (a group also has a colour). */
function NameDialog(props: {
  title: string
  name: string
  color?: BuffSessionMarks.Color
  onClose: () => void
  onSave: (name: string, color: BuffSessionMarks.Color) => void
}) {
  const i18n = useI18n()
  const [name, setName] = useState(props.name)
  const [color, setColor] = useState<BuffSessionMarks.Color>(props.color ?? "blue")
  const [problem, setProblem] = useState<string | undefined>(undefined)
  const save = () => {
    if (!name.trim())
      return setProblem(i18n.buff.t("{field}: the field cannot be empty.", { field: i18n.buff.t("Name") }))
    props.onSave(name.trim(), color)
    props.onClose()
  }
  return (
    <Dialog
      open
      size="sm"
      title={props.title}
      onOpenChange={(open) => !open && props.onClose()}
      closeLabel={i18n.t("common.close")}
    >
      <DialogBody>
        <form
          data-component="buff-session-name"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <Field label={i18n.buff.t("Name")} error={problem}>
            <Input
              autoFocus
              value={name}
              onChange={(event) => {
                setName(event.currentTarget.value)
                setProblem(undefined)
              }}
            />
          </Field>
          {props.color !== undefined && (
            <Field label={i18n.buff.t("Color")}>
              <div role="radiogroup" className="flex flex-wrap gap-1.5">
                {BuffSessionMarks.COLORS.map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    type="button"
                    role="radio"
                    aria-checked={value === color}
                    variant={value === color ? "primary" : "outline"}
                    onClick={() => setColor(value)}
                  >
                    {i18n.buff.t(COLOR_LABEL[value])}
                  </Button>
                ))}
              </div>
            </Field>
          )}
        </form>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={props.onClose}>
          {i18n.buff.t("Cancel")}
        </Button>
        <Button variant="primary" data-action="buff-session-name-save" onClick={save}>
          {i18n.buff.t("Save")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

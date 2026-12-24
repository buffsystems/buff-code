// Every session of the server beside the work (#584, Buff #452), Recents (#922, #1031 — like Claude
// Code): every chat of the machine, whoever started it (the window, the console, the phone, outside
// projects), the pinned over everything (#1241) and groups first, then one list by the last change;
// one icon can leave its chats alone; each row with its state as a
// mark before the title and its time. A row's menu pins, renames, files into a group and archives;
// the archive restores. Marks are the core's. The field-shaped button on top opens the chat search
// (#1032): titles, projects and what was said — it used to be a small box filtering this column.

import {
  Button,
  ChatIconFilter,
  ChatRow,
  Dialog,
  DialogBody,
  DialogFooter,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Field,
  IconButton,
  Input,
  Segmented,
  SidebarDate,
  SidebarGroup,
  SidebarSection,
  Tooltip,
} from "@buff/ui/react"
import { changedWords, sidebarLists, type ChatState, type ChatsView } from "@buff/ui/sidebar"
import { pathKey } from "@opencode/app/react-reuse/path-key"
import { useCore } from "../../react/core"
import { displayName, homeProjectForSession, type HomeProject } from "../../home/model"
import { useMachineProjects, type MachineHome } from "../../home/machine-projects"
import { openHomeProjects, setHomeSelection } from "../../home/selection"
import { useDirectoryPicker } from "../directory-picker/picker"
import { useNavigate } from "../../router/router"
import { loadHomeSessionIndex, mergeHomeSessionIndex } from "@opencode/app/react-reuse/home-session-index"
import { sessionLabel } from "@opencode/app/react-reuse/session-title"
import { BuffMobile } from "@opencode/schema/buff-mobile"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import type { SessionInfo } from "@opencode/client/promise"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useChangeChatIcon } from "./chat-icon"
import { followDeletions } from "./deletions"
import { useMarkChange } from "./mark-change"
import { pinnedRows, rowsWithIcon, usedIcons } from "./marked"
import { sessionRows, unviewed, type Row } from "./rows"
import { useBackgroundChats, useBackgroundChatsSync } from "./background-chats"
import { rowState } from "./row-state"
import { sessionStatus } from "./status"
import { useWorkingChats } from "./working"
import { followUnknown } from "./live"
import { ScheduledSection } from "./scheduled"
import { foldRunSections, isRuns, type Entry } from "./runs"
import { RunsRow, useRunsView, type RunsView } from "./runs-row"
import { followSetupOpened } from "./setup"
import { askedHere, followAskedHere } from "../../core/asked-here"
import { sessionTreeIDs } from "@opencode/app/react-reuse/session-request-tree"
import { Ellipsis, Folder, FolderOpen, Info, Plus, Trash2 } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { serverKey, type Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { ImproveMenuItem } from "../../buff/improve/menu-item"
import { ExportDialog } from "../../session/export/export-dialog"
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
  useBackgroundChatsSync(props.server)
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
  const working = useWorkingChats(props.server)
  const rows = useMemo(
    () =>
      sessionRows(
        mergeHomeSessionIndex(index.data ?? [], Object.values(live)),
        (session) => sessionLabel(session, i18n.buff.t),
        working,
      ),
    [index.data, live, i18n, working],
  )
  useMarkViewed(props.server, props.current ? live[props.current] : undefined)
  // #1066: how the chats are shown — the projects over the chats outside them, or every chat in
  // one list; the choice is kept.
  const [view, setView] = useChatsView()
  const machine = useMachineProjects(props.server)
  const owner = useMemo(() => ownerOf(machine.list, machine.home), [machine.list, machine.home])
  // A self-setup chat is a chat like any other now: it stands in its project or among the recents.
  // #1241: the pinned of every project stand over all the lists, and only there.
  const pinned = useMemo(() => pinnedRows(rows, marks), [rows, marks])
  const rest = useMemo(() => {
    const over = new Set(pinned.map((row) => row.id))
    return rows.filter((row) => !over.has(row.id))
  }, [rows, pinned])
  // #1241: the chats of one icon alone, while it is looked for.
  const [iconKey, setIconKey] = useState<string | null>(null)
  const used = useMemo(() => usedIcons(rows, marks), [rows, marks])
  const looked = used.find((icon) => icon.key === iconKey)
  const listed = useMemo(
    () =>
      rest
        .filter((row) => view === "recents" || owner(row.session) === "home" || owner(row.session) === undefined)
        .map((row) => (row.setup ? { ...row, setup: false } : row)),
    [rest, view, owner],
  )
  // #1100: an automation's runs are one row, in the day of the newest.
  const sections = foldRunSections(
    BuffSessionMarks.sections(listed, marks, Date.now()).filter(
      (section) => section.kind !== "setup" && (section.kind === "group" || section.items.length > 0),
    ),
  )
  const runs = useRunsView(props.server)
  const archived = BuffSessionMarks.archive(rows, marks)
  const openSession = useOpenSession(props.server)
  const latest = useRef({ refresh: index.refetch, show: openSession, current: props.current })
  latest.current = { refresh: index.refetch, show: openSession, current: props.current }
  useEffect(() => followAskedHere(props.server.event), [props.server])
  // #860: a setup session opened from the chat on screen shows at once. #1261: only in the window
  // where the person asked for it — every window knows every live chat (`followUnknown`).
  useEffect(() => {
    if (!connected) return
    const stop = new AbortController()
    void followSetupOpened(props.server.api(), {
      signal: stop.signal,
      askedHere: (sessionID) => {
        const current = latest.current.current
        const sessions = Object.values(props.server.data.state.get().session.info)
        return !!current && askedHere(sessionID) && sessionTreeIDs(sessions, current).includes(sessionID)
      },
      refresh: () => void latest.current.refresh(),
      show: (session) => latest.current.show(session),
    }).catch(() => undefined)
    return () => stop.abort()
  }, [connected, props.server])
  return (
    <div data-component="buff-sessions" className="flex flex-col gap-2">
      <SidebarSection inset>
        <div className="ui-side-view">
          <Segmented
            className="ui-segmented--track"
            label={i18n.buff.t("How the chats are shown")}
            value={view}
            onChange={setView}
            options={[
              { id: "projects", label: i18n.buff.t("Projects") },
              { id: "recents", label: i18n.buff.t("Recents") },
            ]}
          />
          <ChatIconFilter used={used} value={looked?.key ?? null} onChange={setIconKey} />
        </div>
      </SidebarSection>
      {looked ? (
        <SidebarGroup title={i18n.buff.t("Chats with the icon · {count}", { count: looked.count })}>
          <Entries
            entries={rowsWithIcon(rows, marks, looked.key)}
            server={props.server}
            marks={marks}
            current={props.current}
            runs={runs}
          />
        </SidebarGroup>
      ) : (
        <>
          {pinned.length > 0 && (
            <div data-section="pinned">
              <SidebarGroup title={i18n.buff.t("Pinned")}>
                <Entries entries={pinned} server={props.server} marks={marks} current={props.current} runs={runs} />
              </SidebarGroup>
            </div>
          )}
          {sidebarLists(view).includes("projects") && (
            <ProjectsTree
              server={props.server}
              projects={machine.list}
              rows={rows}
              pinned={pinned}
              owner={owner}
              marks={marks}
              current={props.current}
              runs={runs}
            />
          )}
          <SidebarGroup title={i18n.buff.t("Chats")}>
            <ScheduledSection server={props.server} />
            {sections.map((section) => (
              <div key={section.key} data-section={section.key} role="group" className="ui-side-group__body">
                <SectionTitle section={section} server={props.server} />
                {section.items.length === 0 ? (
                  <span className="ui-note px-2.5 text-xs">{i18n.buff.t("Empty — add a chat from its menu.")}</span>
                ) : (
                  <Entries
                    entries={section.items}
                    server={props.server}
                    marks={marks}
                    current={props.current}
                    runs={runs}
                  />
                )}
              </div>
            ))}
            {sections.length === 0 && <span className="ui-note px-2.5 text-xs">{i18n.buff.t("No chats yet.")}</span>}
          </SidebarGroup>
          {archived.length > 0 && (
            <SidebarGroup
              title={i18n.buff.t("Archive · {count}", { count: archived.length })}
              open={archiveOpen}
              onOpenChange={setArchiveOpen}
            >
              {archived.map((row) => (
                <SessionRow key={row.id} row={row} server={props.server} marks={marks} current={false} archived />
              ))}
            </SidebarGroup>
          )}
        </>
      )}
    </div>
  )
}

const VIEW_KEY = "buff.sidebar.view"

/** The chats' view, kept between launches. */
function useChatsView(): [ChatsView, (next: ChatsView) => void] {
  const [view, setView] = useState<ChatsView>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "recents" ? "recents" : "projects"
    } catch {
      return "projects"
    }
  })
  return [
    view,
    (next) => {
      setView(next)
      try {
        localStorage.setItem(VIEW_KEY, next)
      } catch {
        // Not kept: the projects next time.
      }
    },
  ]
}

/** Whose chat it is: a project's folder, `home` for the chats outside projects, or unknown. */
function ownerOf(projects: readonly HomeProject[], home: MachineHome | undefined) {
  return (session: SessionInfo): string | undefined =>
    home && (session.projectID === home.id || pathKey(session.location.directory) === pathKey(home.directory))
      ? "home"
      : homeProjectForSession(session, projects)?.worktree
}

/**
 * The machine's projects in the sidebar (#1066), as the web and the phone list them: a press opens
 * a project's chats and the next one folds them; «+» starts a chat in its folder; «⋯» leads to its
 * page («Подробнее») and takes it off the list («Удалить»).
 */
function ProjectsTree(props: {
  server: Server
  projects: readonly HomeProject[]
  rows: readonly Row[]
  /** They stand over the projects (#1241), so not under their own. */
  pinned: readonly Row[]
  owner: (session: SessionInfo) => string | undefined
  marks: BuffSessionMarks.State
  current?: string
  runs: RunsView
}) {
  const i18n = useI18n()
  const { t } = i18n.buff
  const core = useCore()
  const navigate = useNavigate()
  const tabs = useTabs()
  const pickDirectory = useDirectoryPicker()
  const conn = useServers().find((item) => serverKey(item) === props.server.key)
  const over = new Set(props.pinned.map((row) => row.id))
  const mine = props.rows.find((row) => row.id === props.current && !over.has(row.id))
  const home = mine ? props.owner(mine.session) : undefined
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  // The project of the chat on screen is open, so the chat is in sight.
  useEffect(() => {
    if (home && home !== "home") setOpened((was) => (was.has(home) ? was : new Set([...was, home])))
  }, [home])
  const hidden = BuffSessionMarks.archive(props.rows, props.marks)
  const gone = new Set(hidden.map((row) => row.id))
  const scope = core.scope(props.server.key)
  return (
    <SidebarGroup
      title={t("Projects")}
      action={
        <Tooltip content={t("Add a project")}>
          <IconButton
            icon={Plus}
            size="sm"
            data-action="buff-projects-add"
            aria-label={t("Add a project")}
            disabled={!conn}
            onClick={() => {
              if (!conn) return
              void pickDirectory(conn, { multiple: true }).then((directories) => {
                if (directories.length > 0) openHomeProjects(core, conn, directories)
              })
            }}
          />
        </Tooltip>
      }
    >
      {props.projects.length === 0 && <span className="ui-note px-2.5 text-xs">{t("No projects yet.")}</span>}
      {props.projects.map((project) => {
        const name = displayName(project)
        const open = opened.has(project.worktree)
        const own = props.rows.filter((row) => !gone.has(row.id) && props.owner(row.session) === project.worktree)
        const chats = own.filter((row) => !over.has(row.id)).toSorted((a, b) => b.updated - a.updated)
        // #1100: the project's runs of one automation are one row, as among the chats.
        const entries = foldRunSections([{ key: "recent", title: "", kind: "recent", items: chats }])[0]?.items ?? []
        return (
          <SidebarGroup
            key={project.worktree}
            nested
            title={name}
            icon={open ? <FolderOpen aria-hidden /> : <Folder aria-hidden />}
            open={open}
            onOpenChange={(next) =>
              setOpened((was) => {
                const set = new Set(was)
                if (next) set.add(project.worktree)
                else set.delete(project.worktree)
                return set
              })
            }
            action={
              <>
                <Tooltip content={t("New chat in the project")}>
                  <IconButton
                    icon={Plus}
                    size="sm"
                    data-action="buff-project-new-chat"
                    aria-label={`${t("New chat in the project")}: ${name}`}
                    onClick={() => {
                      const draft = tabs.newDraft({ server: tabServer(props.server.key), directory: project.worktree })
                      tabs.select(draft)
                    }}
                  />
                </Tooltip>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      icon={Ellipsis}
                      size="sm"
                      data-action="buff-project-actions"
                      aria-label={`${t("Project actions")}: ${name}`}
                    />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem
                      data-action="buff-project-details"
                      onSelect={() => {
                        core.serverState.projects(scope).open(project.worktree)
                        setHomeSelection(core, { server: props.server.key, directory: project.worktree })
                        navigate("/")
                      }}
                    >
                      <Info aria-hidden />
                      {t("More about the project")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      data-action="buff-project-remove"
                      onSelect={() => core.serverState.projects(scope).close(project.worktree)}
                    >
                      <Trash2 aria-hidden />
                      {t("Remove")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            }
          >
            {own.length === 0 ? (
              <span className="ui-note px-2.5 text-xs">{t("No chats yet.")}</span>
            ) : (
              <Entries
                entries={entries}
                server={props.server}
                marks={props.marks}
                current={props.current}
                runs={props.runs}
              />
            )}
          </SidebarGroup>
        )
      })}
    </SidebarGroup>
  )
}

/** A list's rows: the chats, and an automation's runs as one row. */
function Entries(props: {
  entries: readonly Entry<Row>[]
  server: Server
  marks: BuffSessionMarks.State
  current?: string
  runs: RunsView
}) {
  const openSession = useOpenSession(props.server)
  return props.entries.map((entry) => {
    if (!isRuns(entry))
      return (
        <SessionRow
          key={entry.id}
          row={entry}
          server={props.server}
          marks={props.marks}
          current={entry.id === props.current}
        />
      )
    return (
      <RunsRow
        key={`runs:${entry.id}`}
        group={entry}
        server={props.server}
        view={props.runs}
        {...(props.current ? { current: props.current } : {})}
        onOpen={openSession}
      />
    )
  })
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
  const changeIcon = useChangeChatIcon(props.server)
  const autoApprove = useShellSettings((settings) => settings.autoApprove)
  const id = props.row.id
  const held = useBackgroundChats(props.server)
  const background = held.waits.has(id)
  const tasks = props.archived ? 0 : (held.counts.get(id) ?? 0)
  const status = useServerData(
    props.server,
    (state) =>
      props.archived
        ? undefined
        : sessionStatus(state, state.session.info[id] ?? props.row.session, autoApprove, props.current, background),
    shallowEqual,
  )
  // Buff (#640): a session started on a phone is marked with it.
  const phone = BuffMobile.phoneOrigin(props.row.session.metadata)
  const pinned = props.marks.pinned.includes(id)
  const icon = props.marks.icons?.[id]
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
            <DropdownMenuItem data-action="buff-sessions-icon" onSelect={() => changeIcon(id, props.row.title)}>
              {i18n.buff.t("Change icon")}
            </DropdownMenuItem>
            <DropdownMenuItem
              data-action="buff-sessions-export"
              onSelect={() =>
                dialog.show((close) => <ExportDialog server={props.server} sessionID={id} onClose={close} />)
              }
            >
              {i18n.buff.t("Export…")}
            </DropdownMenuItem>
            <ImproveMenuItem server={props.server} sessionID={id} title={props.row.title} />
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
        // #1066: the one row of every client — the state as the icon before the name, when the chat
        // last changed at its end.
        <ChatRow
          {...trigger}
          data-component="buff-sessions-row"
          data-session={id}
          data-current={props.current}
          data-status={status?.kind}
          title={props.row.title}
          current={props.current}
          {...rowState(status, i18n.buff.t)}
          {...(icon ? { icon } : {})}
          // Buff (#640): a chat started on a phone says so under its name.
          {...(phone ? { hint: i18n.buff.t("Started on the phone") + (phone.device ? ` · ${phone.device}` : "") } : {})}
          backgroundTasks={tasks}
          time={changedWords(props.row.updated, Date.now(), i18n.locale === "ru" ? "ru" : "en")}
        >
          <button type="button" onClick={open} />
        </ChatRow>
      )}
    </ContextMenu>
  )
}

function SectionTitle(props: { section: BuffSessionMarks.Section<Entry<Row>>; server: Server }) {
  const i18n = useI18n()
  const dialog = useDialog()
  const change = useMarkChange(props.server)
  const group = props.section.group
  if (!group) return <SidebarDate>{i18n.buff.t(props.section.title)}</SidebarDate>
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

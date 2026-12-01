// The window's chat search (#1032): the one search of every Buff client (`@buff/ui`) — a large
// dialog over the machine's chats by title, its projects by name and what was said in the
// conversations (#453). Ctrl/Cmd+K and the field-shaped button of the chats column open it.

import {
  SearchButton,
  SearchDialog,
  useChatSearch,
  type SearchChat,
  type SearchPage,
  type SearchProject,
  type SearchRow,
} from "@buff/ui/react"
import { loadHomeSessionIndex, mergeHomeSessionIndex } from "@opencode/app/react-reuse/home-session-index"
import { sessionLabel } from "@opencode/app/react-reuse/session-title"
import { BuffSearch } from "@opencode/schema/buff-search"
import type { SessionInfo } from "@opencode/client/promise"
import { useQuery } from "@tanstack/react-query"
import { useCallback, useMemo, useRef } from "react"
import { formatKeybindParts, type KeyLabel } from "../../commands/keybind"
import { useCommandRegistration, useCommands } from "../../commands/provider"
import type { Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { useMachineProjects } from "../../home/machine-projects"
import { setHomeSelection } from "../../home/selection"
import { useI18n } from "../../i18n/provider"
import { useConnection, useCore, useServerData } from "../../react/core"
import { useStore } from "../../react/use-store"
import { useNavigate } from "../../router/router"
import { useShellActions } from "../actions"
import { useTabs } from "../tabs/provider"
import { tabServer } from "../tabs/tabs"
import { searchChats, searchHits, searchProjects } from "./chat-search-model"
import { sessionRows } from "./rows"

export const CHAT_SEARCH_ID = "buff.session.search"
/** How many chats with a match one question brings; «Показать ещё» asks for the next ones. */
const PAGE = 20

/** A page of matches inside messages; an engine older than the paged search answers all at once. */
async function ask(server: Server, query: string, after?: string) {
  const rpc = server.api().rpc(BuffSearch.Rpc)
  const page = await rpc.page({ query, limit: PAGE, ...(after ? { after } : {}) }).catch(async () => ({
    results: after ? [] : await rpc.sessions({ query }),
    next: null,
  }))
  return page
}

/** What the search is over and what a choice does — the window's side of the dialog. */
export type ChatSearchSource = {
  chats: readonly SearchChat[]
  projects: readonly SearchProject[]
  /** A page of matches inside messages. */
  ask: (query: string, after?: string) => Promise<SearchPage>
  onPick: (row: SearchRow) => void
}

/** The dialog over a source: the design system's search, «Новый чат» first. */
export function ChatSearchView(props: ChatSearchSource & { onClose: () => void }) {
  const i18n = useI18n()
  const newChat = i18n.t("command.session.new")
  const lead = useMemo(() => [{ id: "newChat", label: newChat, lead: true }], [newChat])
  const search = useChatSearch({
    open: true,
    chats: props.chats,
    projects: props.projects,
    actions: lead,
    ask: props.ask,
  })
  return <SearchDialog open onOpenChange={(open) => !open && props.onClose()} search={search} onPick={props.onPick} />
}

/** What a choice does in the window — done by the opener, where the tabs are. */
type ChatSearchActions = {
  /** Show the chat as a tab; `session` — what the list knows of it. */
  openChat: (id: string, session?: SessionInfo) => void
  newChat: () => void
}

/**
 * The search over a server. It is drawn by the window's dialog host, which stands OUTSIDE the
 * tabs, the commands and the shell's settings (#1038: reading the tabs here took the window
 * down) — so it reads only what the host has (the core, the router, the queries, the language)
 * and is handed the rest as plain callbacks.
 */
function ChatSearchDialog(props: { server: Server; actions: ChatSearchActions; onClose: () => void }) {
  const i18n = useI18n()
  const core = useCore()
  const navigate = useNavigate()
  const server = props.server
  const connected = useConnection(server).status === "connected"
  // The chats column's own list: every chat of the machine, kept fresh by the same query.
  const index = useQuery({
    queryKey: ["home-sessions", server.key],
    enabled: connected,
    queryFn: ({ signal }) =>
      loadHomeSessionIndex((input, options) => server.api().session.list(input, options), signal).catch(
        () => [] as SessionInfo[],
      ),
    retry: false,
    staleTime: 30_000,
  })
  const live = useServerData(server, (state) => state.session.info)
  const machine = useMachineProjects(server)
  const rows = useMemo(
    () =>
      sessionRows(mergeHomeSessionIndex(index.data ?? [], Object.values(live)), (session) =>
        sessionLabel(session, i18n.buff.t),
      ),
    [index.data, live, i18n],
  )
  const chats = useMemo(() => searchChats(rows, machine.list), [rows, machine.list])
  const projects = useMemo(() => searchProjects(machine.list), [machine.list])
  const search = useCallback(
    (query: string, after?: string) =>
      ask(server, query, after).then((page) => ({ hits: searchHits(page.results, machine.list), next: page.next })),
    [server, machine.list],
  )
  const openChat = (id: string) => props.actions.openChat(id, rows.find((row) => row.id === id)?.session)
  const pick = (row: SearchRow) => {
    if (row.kind === "action") return props.actions.newChat()
    if (row.kind === "chat") return openChat(row.id)
    const projectsOf = core.serverState.projects(core.scope(server.key))
    if (row.kind === "project") {
      // The project's page: Home with the project shown, as its card on «Проекты» opens it.
      projectsOf.open(row.id)
      setHomeSelection(core, { server: server.key, directory: row.id })
      return navigate("/")
    }
    // A match opens its chat, and its project among the window's open ones.
    openChat(row.chat)
    if (row.projectId) projectsOf.open(row.projectId)
  }
  return <ChatSearchView chats={chats} projects={projects} ask={search} onPick={pick} onClose={props.onClose} />
}

/** Opens the chat search over the given server. Called where the tabs are: inside the shell. */
function useOpenChatSearch(server: Server | undefined) {
  const dialog = useDialog()
  const tabs = useTabs()
  const shell = useShellActions()
  // The dialog acts through what the shell is at the moment of the choice, not of the opening.
  const latest = useRef({ tabs, shell })
  latest.current = { tabs, shell }
  if (!server) return undefined
  const actions: ChatSearchActions = {
    openChat: (id, session) => {
      if (session) server.data.session.remember(session)
      const now = latest.current.tabs
      now.select(now.addSessionTab({ server: tabServer(server.key), sessionId: id }))
    },
    newChat: () => latest.current.shell.openNewTab(),
  }
  return () => void dialog.show((close) => <ChatSearchDialog server={server} actions={actions} onClose={close} />)
}

/** «Поиск» (mod+k; mod+alt+f is the old conversations search's) — the command that opens the search. */
export function useChatSearchShortcut(open: (() => void) | undefined) {
  const i18n = useI18n()
  useCommandRegistration("buff-session-search", () => [
    {
      id: CHAT_SEARCH_ID,
      title: i18n.buff.t("Search"),
      category: i18n.t("command.category.view"),
      keybind: "mod+k,mod+alt+f",
      disabled: !open,
      onSelect: () => open?.(),
    },
  ])
}

/** The search over the given server, from anywhere in the window. */
export function useChatSearchCommand(server: Server | undefined) {
  useChatSearchShortcut(useOpenChatSearch(server))
}

/** The way in, shaped as the field the search opens, with the shortcut's keys. */
export function ChatSearchField(props: { onOpen: () => void }) {
  const i18n = useI18n()
  const commands = useCommands()
  useStore(commands.changes, (list) => list)
  const keybind = commands.keybind(CHAT_SEARCH_ID)
  return (
    <SearchButton
      label={i18n.buff.t("Search")}
      keys={keybind ? formatKeybindParts(keybind, (key: KeyLabel) => i18n.t(key)) : []}
      onClick={props.onOpen}
    />
  )
}

/** The field at the top of the chats column. */
export function ChatSearchButton(props: { server: Server }) {
  const open = useOpenChatSearch(props.server)
  return <ChatSearchField onOpen={() => open?.()} />
}

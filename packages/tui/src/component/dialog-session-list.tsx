import { createMemo, createResource, createSignal, onMount, Show } from "solid-js"
import path from "path"
import type { SessionInfo } from "@opencode/client"
import { Project } from "@opencode/schema/project"
import { TextAttributes } from "@opentui/core"
import type { RGBA } from "@opentui/core"
import { useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useRoute } from "../context/route"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { Locale } from "../util/locale"
import { useTheme } from "../context/theme"
import { useClient } from "../context/client"
import { useLocal } from "../context/local"
import { createDebouncedSignal } from "../util/signal"
import { useToast } from "../ui/toast"
import { DialogSessionRename } from "./dialog-session-rename"
import { Spinner } from "./spinner"
import { errorMessage } from "../util/error"
import { n, t } from "../feature-plugins/buff/locale"
import { localeTag } from "../feature-plugins/buff/locale-state"
import { phoneNote } from "../feature-plugins/buff/phone-note"
import { sessionLabel } from "../feature-plugins/buff/session-label"
import { useSessionTabs } from "../context/session-tabs"
import { useStorage } from "../context/storage"
import { useConfig } from "../config"
import { withTimestampedFallback } from "@opencode/util/session-title-fallback"
import { projectName } from "../util/project"
import { useLocation } from "../context/location"
import { BuffSetup } from "@opencode/schema/buff-setup"
import { useBackgroundChats } from "../feature-plugins/buff/background-chats"
import { useSessionMarks } from "../feature-plugins/buff/session-marks"
import { BuffSearch } from "@opencode/schema/buff-search"
import { chatIconKey, usedChatIcons } from "@buff/ui/sidebar"
import { ChatIconSpan } from "../feature-plugins/buff/chat-icon"
import { DialogChatIcon, DialogChatIconFilter } from "./dialog-chat-icon"

export function DialogSessionList(props: {
  /** Only the chats of this icon (#1241). */
  icon?: string
}) {
  const dialog = useDialog()
  const route = useRoute()
  const data = useData()
  const theme = useTheme().surface("dialog")
  const client = useClient()
  const local = useLocal()
  const sessionTabs = useSessionTabs()
  const config = useConfig().data
  const toast = useToast()
  const activeLocation = useLocation()
  const [filter, setFilter] = createSignal("")
  const shortcuts = Keymap.useShortcuts()
  const [search, setSearch] = createDebouncedSignal("", 150)
  const [toDelete, setToDelete] = createSignal<string>()
  const [prefs, updatePrefs] = useStorage().store("session-list", {
    initial: { allProjects: config.tabs?.scope !== "cwd" },
  })
  const allProjects = () => prefs.allProjects
  // Buff (#452): закрепление и архив — общие с окном; архив открывается отдельным видом.
  const marks = useSessionMarks()
  // Buff (#1215): ход закончен, а фоновая работа чата ещё идёт — он продолжит сам.
  const background = useBackgroundChats()
  const [archive, setArchive] = createSignal(false)
  const failed = (error: unknown) => toast.show({ message: errorMessage(error), variant: "error", duration: 5000 })
  const pickerLocation = () =>
    (route.data.type === "session" ? data.session.get(route.data.sessionID)?.location : undefined) ??
    activeLocation.ref ??
    data.location.default()

  const [searchResults, { mutate: setSearchResults }] = createResource(
    () => ({
      query: search().trim(),
      allProjects: allProjects(),
      location: pickerLocation(),
    }),
    async ({ query, allProjects, location }) => {
      try {
        if (!data.location.info(location)) await data.location.sync(location)
        const current = data.location.info(location)
        if (!current) throw new Error("Location unavailable")
        const response = await client.api.session.list({
          ...(allProjects
            ? {}
            : current.project.id === Project.ID.global
              ? { directory: current.directory }
              : {
                  project: current.project.id,
                  subpath: path.relative(current.project.directory, current.directory).replaceAll("\\", "/"),
                }),
          ...(query ? { search: query } : {}),
          limit: 50,
          order: "desc",
          parentID: null,
        })
        return { query, allProjects, sessions: response.data, error: undefined }
      } catch (error) {
        // A transient transport failure must degrade search, not crash the TUI
        // through the root ErrorBoundary when the errored resource is read.
        return { query, allProjects, sessions: [] as SessionInfo[], error }
      }
    },
  )

  // Buff (#453): тот же запрос ищется и в тексте переписки.
  const [contentResults] = createResource(
    () => (BuffSearch.problem(search()) ? undefined : search().trim()),
    (query) =>
      client.api
        .rpc(BuffSearch.Rpc)
        .sessions({ query })
        .catch(() => []),
  )
  const currentSessionID = createMemo(() => (route.data.type === "session" ? route.data.sessionID : undefined))
  const localSessions = createMemo(() => {
    const query = filter().trim().toLowerCase()
    const current = data.location.info(pickerLocation())
    const sessions = data.session
      .list()
      .filter(
        (session) =>
          allProjects() ||
          (session.projectID === current?.project.id && session.location.directory === current.directory),
      )
    if (!query) return sessions
    return sessions.filter(
      (session) => !session.parentID && withTimestampedFallback(session).toLowerCase().includes(query),
    )
  })
  const sessions = createMemo(() => {
    const query = filter().trim()
    const local = localSessions()
    if (query !== search().trim()) return searchResults.latest?.sessions ?? local
    if (searchResults.loading) return searchResults.latest?.sessions ?? []
    const result = searchResults()
    if (result?.query !== query || result.allProjects !== allProjects() || result.error) return local
    return result.sessions
  })
  const searchState = createMemo(() => {
    const query = filter().trim()
    if (query !== search().trim() || searchResults.loading)
      return { message: query ? t("Searching chats…") : t("Loading chats…"), error: false }
    const result = searchResults()
    if (result?.query === query && result.error)
      return {
        message: query ? t("Could not search chats. Change the search to try again.") : t("Could not load chats."),
        error: true,
      }
    return { message: query ? t("No chats found") : t("No chats available"), error: false }
  })

  // Buff (#1241): закреплённые и со значком — и те, до которых страница списка не дошла.
  const [marked] = createResource(
    () => marks.marked().join(" "),
    (ids) =>
      Promise.all(
        ids
          .split(" ")
          .filter(Boolean)
          .map(
            (sessionID) => data.session.get(sessionID) ?? client.api.session.get({ sessionID }).catch(() => undefined),
          ),
      ).then((found) => found.filter((session) => session !== undefined)),
    { initialValue: [] },
  )
  const markedHere = createMemo(() => {
    const current = data.location.info(pickerLocation())
    return marked.latest.filter(
      (session) =>
        !session.parentID &&
        !marks.isSide(session.id) &&
        !marks.isArchived(session.id) &&
        (allProjects() || session.projectID === current?.project.id),
    )
  })
  const usedIcons = createMemo(() => usedChatIcons(markedHere().map((session) => ({ icon: marks.icon(session.id) }))))
  const looked = createMemo(() => usedIcons().find((used) => used.key === props.icon))
  const iconKeyOf = (sessionID: string) => {
    const icon = marks.icon(sessionID)
    return icon && chatIconKey(icon)
  }
  const back = (icon?: string) => dialog.replace(() => <DialogSessionList icon={icon} />)

  const quickSwitchHint = createMemo(() => {
    if (sessionTabs.enabled()) return
    const first = shortcuts.get("session.quick_switch.1")
    const last = shortcuts.get("session.quick_switch.9")
    if (!first || !last) return
    return quickSwitchRange(first, last)
  })
  const quickSwitchFooterHints = createMemo(() => {
    const hint = quickSwitchHint()
    return hint && local.session.slots().length > 0 ? [{ title: t("switch"), label: hint }] : []
  })
  const currentProjectName = createMemo(() => {
    const current = data.location.info(pickerLocation())
    if (!current) return ""
    const project = data.project.get(current.project.id)
    return projectName(project) ?? ""
  })

  const options = createMemo(() => {
    const today = new Date().toDateString()
    // Buff (#472): заголовок дня — на языке человека (группировка — по-прежнему по toDateString).
    const day = (date: Date) =>
      date.toLocaleDateString(localeTag(), {
        weekday: "short",
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    const icon = looked()
    const query = filter().trim().toLowerCase()
    // Закреплённые и со значком видны, как бы давно их ни открывали (#1241); поиск ищет и по ним.
    const extra = markedHere().filter(
      (session) =>
        (icon || marks.isPinned(session.id)) &&
        (!query || sessionLabel(withTimestampedFallback(session)).toLowerCase().includes(query)),
    )
    const listing = icon
      ? [...sessions(), ...extra].toSorted((a, b) => b.time.updated - a.time.updated)
      : [...sessions(), ...extra]
    const sessionMap = new Map(
      listing
        .filter((session) => !icon || iconKeyOf(session.id) === icon.key)
        .filter(
          (session) => !session.parentID && !marks.isSide(session.id) && marks.isArchived(session.id) === archive(),
        )
        .map((session) => [session.id, session]),
    )
    // Закреплённые — самые первые (#1241), за ними своей группой чаты режима «Настройка» (#765).
    const pinned = archive() ? [] : marks.pinned().filter((sessionID) => sessionMap.has(sessionID))
    const setup = archive()
      ? []
      : [...sessionMap.values()].filter((session) => BuffSetup.isSetup(session) && !marks.isPinned(session.id))
    const pinnedSet = new Set([...pinned, ...setup.map((session) => session.id)])
    const slotByID = new Map(local.session.slots().map((sessionID, index) => [sessionID, index + 1]))

    const option = (session: SessionInfo, category: string) => {
      const directory = session.location.directory
      const project = data.project.get(session.projectID)
      const root = session.subpath ? path.resolve(directory, ...session.subpath.split("/").map(() => "..")) : directory
      const relative = path.relative(project?.canonical ?? root, root)
      const footer =
        relative.startsWith("..") || path.isAbsolute(relative)
          ? Locale.truncate(path.basename(relative), 25)
          : undefined
      const slot = sessionTabs.enabled() ? undefined : slotByID.get(session.id)
      const deleting = toDelete() === session.id
      const running =
        data.session.status(session.id) === "running" ||
        data.session.family(session.id).some((id) => data.session.status(id) === "running")
      const waits = !running && background.has(session.id)
      const held = background.count(session.id)
      const icon = deleting ? undefined : marks.icon(session.id)
      const title = sessionLabel(withTimestampedFallback(session))
      return {
        title: deleting ? t("Press {key} again to confirm", { key: shortcuts.get("session.delete") ?? "" }) : title,
        titleView:
          icon && icon.type !== "none" ? (
            <>
              <ChatIconSpan icon={icon} />
              {Locale.truncate(title, 58)}
            </>
          ) : undefined,
        value: session.id,
        category,
        // Buff (#640): a session started on a phone says from which.
        description:
          [
            held > 0 ? t("Background tasks: {count}", { count: held }) : waits && t("Waiting for a background task"),
            phoneNote(session),
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
        footer,
        bg: deleting ? theme.background.action.destructive.focused : undefined,
        fg: deleting ? theme.text.action.destructive.focused : undefined,
        gutter: running
          ? (color: RGBA) => <Spinner color={color} />
          : slot === undefined
            ? undefined
            : () => <text fg={theme.hue.accent[200]}>{slot}</text>,
      }
    }

    const remaining = [...sessionMap.values()]
      .filter((session) => !pinnedSet.has(session.id))
      .map((session) => {
        const updated = new Date(session.time.updated)
        return option(session, updated.toDateString() === today ? t("Today") : day(updated))
      })

    const listed = new Set([...pinned, ...remaining.map((item) => item.value)])
    const inContent = (BuffSearch.problem(filter()) || archive() || icon ? [] : (contentResults.latest ?? []))
      .filter(
        (result) =>
          !listed.has(result.sessionID) && !marks.isArchived(result.sessionID) && !marks.isSide(result.sessionID),
      )
      .map((result) => ({
        title: result.title || t("Untitled"),
        value: result.sessionID,
        category: t("In the conversation"),
        description: `${t(BuffSearch.ROLE[result.role])}: ${result.fragment.before}«${result.fragment.match}»${result.fragment.after}`,
        footer: BuffSearch.moreLabel(result.more, n),
        bg: undefined,
        fg: undefined,
        gutter: undefined,
      }))
    return [
      ...pinned.map((sessionID) => option(sessionMap.get(sessionID)!, t("Pinned"))),
      ...setup.toSorted((a, b) => b.time.updated - a.time.updated).map((session) => option(session, t("Self-setup"))),
      ...remaining,
      ...inContent,
    ]
  })

  onMount(() => dialog.setSize("large"))

  return (
    <DialogSelect
      title={t("Chats")}
      titleView={
        <box flexDirection="row">
          <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
            {archive() ? t("Chat archive") : t("Chats")}
          </text>
          <Show when={looked()}>
            {(used) => (
              <text fg={theme.text.muted}>
                {"  "}
                <ChatIconSpan icon={used().icon} />
                {used().count}
              </text>
            )}
          </Show>
          <Show when={!allProjects() && currentProjectName()}>
            <text fg={theme.text.muted}> {t("for {project}", { project: currentProjectName() })}</text>
          </Show>
        </box>
      }
      options={options()}
      skipFilter={true}
      current={currentSessionID()}
      onFilter={(query) => {
        setFilter(query)
        setSearch(query)
      }}
      bindings={[
        {
          bind: "ctrl+a",
          title: allProjects() ? t("Show current directory chats") : t("Show all project chats"),
          group: t("Dialog"),
          run: () => {
            void updatePrefs((draft) => {
              draft.allProjects = !draft.allProjects
            }).catch(() => {})
          },
        },
        {
          bind: "ctrl+y",
          title: archive() ? t("Show chats") : t("Show archive"),
          group: t("Dialog"),
          run: () => setArchive(!archive()),
        },
      ]}
      emptyView={
        <box paddingLeft={4} paddingRight={4}>
          <text fg={searchState().error ? theme.text.feedback.error.base : theme.text.muted}>
            {searchState().message}
          </text>
        </box>
      }
      noMatchView={
        <box paddingLeft={4} paddingRight={4}>
          <text fg={searchState().error ? theme.text.feedback.error.base : theme.text.muted}>
            {searchState().message}
          </text>
        </box>
      }
      onMove={() => setToDelete(undefined)}
      onSelect={(option) => {
        route.navigate({ type: "session", sessionID: option.value })
        dialog.clear()
      }}
      actions={[
        {
          command: "session.pin.toggle",
          title: t("pin/unpin"),
          hidden: archive(),
          onTrigger: (option) => {
            const on = !marks.isPinned(option.value)
            void marks.change({ type: "pin", sessionID: option.value, on }).catch(failed)
            // Быстрые слоты (без вкладок) ведёт прежнее локальное закрепление — держим их в ногу.
            if (!sessionTabs.enabled() && local.session.isPinned(option.value) !== on)
              local.session.togglePin(option.value)
          },
        },
        {
          command: "session.icon.change",
          title: t("icon"),
          hidden: archive(),
          onTrigger: (option) =>
            dialog.replace(() => (
              <DialogChatIcon sessionID={option.value} title={option.title} onDone={() => back(props.icon)} />
            )),
        },
        {
          command: "session.icon.filter",
          title: t("find by icon"),
          selection: "none",
          hidden: archive() || usedIcons().length === 0,
          onTrigger: () =>
            dialog.replace(() => <DialogChatIconFilter used={usedIcons()} current={looked()?.key} onDone={back} />),
        },
        {
          command: "session.archive.toggle",
          title: archive() ? t("out of archive") : t("to archive"),
          onTrigger: (option) =>
            void marks.change({ type: "archive", sessionID: option.value, on: !archive() }).catch(failed),
        },
        {
          command: "session.delete",
          title: t("delete"),
          onTrigger: (option: { value: string }) => {
            if (toDelete() !== option.value) {
              setToDelete(option.value)
              return
            }
            void client.api.session
              .remove({ sessionID: option.value })
              .then(() => {
                setSearchResults((result) =>
                  result
                    ? { ...result, sessions: result.sessions.filter((session) => session.id !== option.value) }
                    : result,
                )
              })
              .catch((error) => {
                setToDelete(undefined)
                toast.show({
                  message: t("Failed to delete chat: {error}", { error: errorMessage(error) }),
                  variant: "error",
                  duration: 5000,
                })
              })
          },
        },
        {
          command: "session.rename",
          title: t("rename"),
          onTrigger: (option: { value: string; title: string }) =>
            DialogSessionRename.show(dialog, option.value, option.title),
        },
      ]}
      footerHints={[
        ...quickSwitchFooterHints(),
        { title: allProjects() ? t("current directory") : t("all projects"), label: "ctrl+a", side: "right" },
        { title: archive() ? t("chats") : t("archive"), label: "ctrl+y", side: "right" },
      ]}
    />
  )
}

function quickSwitchRange(first: string, last: string) {
  const prefix = first.slice(0, -1)
  if (first.endsWith("1") && last === `${prefix}9`) return `${prefix}1-9`
  return t("{first} through {last}", { first, last })
}

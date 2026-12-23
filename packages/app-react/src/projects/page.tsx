// The Projects page (#1031, like Claude Code's): every project of the machine as a card — opened in
// this window, made on the phone or in the console — and a card for the chats outside projects. A
// card opens the project's page on Home: its chats by day with their filters.

import { Button, Chip, ChipRow, Input, Panel } from "@buff/ui/react"
import { loadHomeSessionIndex, mergeHomeSessionIndex } from "@opencode/app/react-reuse/home-session-index"
import { useQuery } from "@tanstack/react-query"
import { FolderPlus } from "lucide-react"
import { useMemo, useState } from "react"
import { BuffPage, WithFirstServer } from "../buff/page"
import { serverKey, type Server } from "../core/servers"
import { useMachineProjects } from "../home/machine-projects"
import { openHomeProjects, setHomeSelection } from "../home/selection"
import { useI18n } from "../i18n/provider"
import { useConnection, useCore, useServerData, useServers } from "../react/core"
import { useNavigate } from "../router/router"
import { useDirectoryPicker } from "../shell/directory-picker/picker"
import { lastMessageLabel } from "../shell/sessions/rows"
import { useWorkingChats } from "../shell/sessions/working"
import { projectCards, type ProjectCard } from "./model"

export function ProjectsScreen() {
  return <WithFirstServer>{(server) => <ProjectsPage server={server} />}</WithFirstServer>
}

function ProjectsPage(props: { server: Server }) {
  const i18n = useI18n()
  const { t } = i18n.buff
  const core = useCore()
  const navigate = useNavigate()
  const pickDirectory = useDirectoryPicker()
  const conn = useServers().find((item) => serverKey(item) === props.server.key)
  const [query, setQuery] = useState("")
  const [order, setOrder] = useState<"activity" | "name">("activity")
  const machine = useMachineProjects(props.server)
  const connected = useConnection(props.server).status === "connected"
  const index = useQuery({
    queryKey: ["home-sessions", props.server.key],
    enabled: connected,
    queryFn: ({ signal }) =>
      loadHomeSessionIndex((input, options) => props.server.api().session.list(input, options), signal),
    retry: false,
    staleTime: 30_000,
  })
  const live = useServerData(props.server, (state) => state.session.info)
  const active = useServerData(props.server, (state) => state.session.active)
  const working = useWorkingChats(props.server)
  const cards = useMemo(() => {
    const running = new Set(Object.keys(active).filter((id) => active[id] === "running"))
    const sessions = mergeHomeSessionIndex(index.data ?? [], Object.values(live))
    return projectCards({ projects: machine.list, home: machine.home, sessions, running, working, order })
  }, [index.data, live, active, working, machine.list, machine.home, order])
  const needle = query.trim().toLowerCase()
  const shown = cards.filter((card) => !needle || nameOf(card, t).toLowerCase().includes(needle))
  const open = (card: ProjectCard) => {
    const directory = card.project?.worktree ?? machine.home?.directory
    if (!directory) return
    if (card.project) core.serverState.projects(core.scope(props.server.key)).open(directory)
    setHomeSelection(core, { server: props.server.key, directory })
    navigate("/")
  }
  const create = () => {
    if (!conn) return
    void pickDirectory(conn, { multiple: true }).then((directories) => {
      if (!directories.length) return
      openHomeProjects(core, conn, directories)
      navigate("/")
    })
  }
  return (
    <BuffPage component="buff-projects">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="ui-title ui-title--lg">{t("Projects")}</h1>
          <p className="ui-note">
            {t("Every project of this computer — opened here, made on the phone or in the console.")}
          </p>
        </div>
        <Button variant="primary" size="sm" data-action="buff-projects-new" onClick={create}>
          <FolderPlus aria-hidden className="size-4" />
          {t("New project")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          compact
          className="min-w-[200px] max-w-[420px] flex-1"
          aria-label={t("Search projects")}
          placeholder={t("Search projects")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <ChipRow label={t("Order")}>
          {(["activity", "name"] as const).map((value) => (
            <Chip key={value} size="sm" pressed={order === value} onClick={() => setOrder(value)}>
              {t(value === "activity" ? "By activity" : "By name")}
            </Chip>
          ))}
        </ChipRow>
      </div>
      {shown.length === 0 ? (
        <p className="ui-note">{needle ? t("Nothing found.") : t("No projects yet.")}</p>
      ) : (
        <div
          data-component="buff-project-cards"
          className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(240px,1fr))]"
        >
          {shown.map((card) => (
            <ProjectCardView key={card.key} card={card} onOpen={() => open(card)} />
          ))}
        </div>
      )}
    </BuffPage>
  )
}

const nameOf = (card: ProjectCard, t: (text: string) => string) =>
  card.key === "home" ? t("Without a project") : card.name

function ProjectCardView(props: { card: ProjectCard; onOpen: () => void }) {
  const i18n = useI18n()
  const { t, n } = i18n.buff
  const card = props.card
  const home = card.key === "home"
  return (
    <Panel
      className="cursor-pointer p-3.5 hover:bg-accent"
      data-project={card.key}
      role="button"
      tabIndex={0}
      onClick={props.onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          props.onOpen()
        }
      }}
    >
      <div className="flex min-h-[96px] flex-col gap-1.5">
        <span className="ui-title ui-title--sm truncate" dir="auto">
          {nameOf(card, t)}
        </span>
        <span className="ui-note truncate" dir={home ? "auto" : "ltr"} title={card.project?.worktree}>
          {home
            ? t("Chats outside projects, in the computer's home folder")
            : card.project?.description || card.project?.worktree}
        </span>
        <span className="mt-auto flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            {card.chats} {n(card.chats, "chat|chats")}
            {card.running > 0 && ` · ${t("Running: {count}", { count: card.running })}`}
          </span>
          {card.updated !== undefined && (
            <span className="ms-auto">{lastMessageLabel(card.updated, Date.now(), i18n.intl)}</span>
          )}
        </span>
      </div>
    </Panel>
  )
}

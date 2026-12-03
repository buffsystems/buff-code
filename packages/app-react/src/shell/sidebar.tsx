// The window's sidebar (#584, Buff #452; one for the web, the window and the phone since #1066): the
// Buff Code mark opens a new chat, «свернуть» folds the column; under them — the one menu of the
// shared map (@buff/ui/sidebar), each page with its keys, and the chats. The head stays; the rest
// scrolls as one.

import {
  BrandMark,
  IconButton,
  Kbd,
  Nav,
  NavItem,
  ResizeHandle,
  SidebarBrand,
  SidebarFrame,
  SidebarSection,
  Tooltip,
} from "@buff/ui/react"
import { sidebarItems, type SidebarItem } from "@buff/ui/sidebar"
import {
  CalendarClock,
  PanelLeftClose,
  Search,
  Settings,
  Smartphone,
  SquarePen,
  Workflow,
  type LucideIcon,
} from "lucide-react"
import { useState, type ReactNode } from "react"
import { formatKeybindParts, type KeyLabel } from "../commands/keybind"
import { useCommandRegistration, useCommands } from "../commands/provider"
import { useI18n } from "../i18n/provider"
import { useStore } from "../react/use-store"
import { useNavigate, useRoute } from "../router/router"
import { useSettingsState, useSettingsSurface } from "../settings/context"
import { useShellActions } from "./actions"
import { CHAT_SEARCH_ID } from "./sessions/chat-search"
import { UpdateButton, useUpdaterState } from "./updates/update-button"
import { updateNotice } from "./updates/updater"
import { macClearance, useDesktopChrome } from "./titlebar/chrome"

/** The menu in its one order, the same on the web, in the window and on the phone. */
const MENU = sidebarItems("window")

/** The commands that open the menu's pages: each has keys of its own, shown beside its row. */
const OPEN = {
  automations: "buff.automations.open",
  workflows: "buff.workflows.open",
  phone: "buff.phone.open",
} as const

export function VerticalSidebar(props: { sessions?: ReactNode }) {
  const i18n = useI18n()
  const { t } = i18n.buff
  const route = useRoute()
  const navigate = useNavigate()
  const actions = useShellActions()
  const commands = useCommands()
  useStore(commands.changes, (list) => list)
  const surface = useSettingsSurface()
  const tab = useSettingsState((state) => (state.view.type === "project" ? undefined : state.view.tab))
  const update = updateNotice(useUpdaterState()).visible
  const [width, setWidth] = useState(300)
  const clearance = macClearance(useDesktopChrome())
  const settings = route.name === "settings"
  useCommandRegistration("buff-sidebar", () => [
    {
      id: OPEN.automations,
      title: t("Automations"),
      keybind: "mod+shift+m",
      onSelect: () => navigate("/automations"),
    },
    {
      id: OPEN.workflows,
      title: t("Workflows"),
      keybind: "mod+shift+l",
      onSelect: () => navigate("/workflows"),
    },
    { id: OPEN.phone, title: t("Phone"), keybind: "mod+shift+p", onSelect: () => surface.open("phone") },
  ])
  const rows: Record<
    SidebarItem,
    { icon: LucideIcon; label: string; command: string; action: string; current?: boolean; run: () => void } | null
  > = {
    search: {
      icon: Search,
      label: t("Search"),
      command: CHAT_SEARCH_ID,
      action: "buff-search-open",
      run: () => commands.trigger(CHAT_SEARCH_ID),
    },
    automations: {
      icon: CalendarClock,
      label: t("Automations"),
      command: OPEN.automations,
      action: "buff-automations-open",
      current: route.name === "automations",
      run: () => navigate("/automations"),
    },
    workflows: {
      icon: Workflow,
      label: t("Workflows"),
      command: OPEN.workflows,
      action: "buff-workflows-open",
      current: route.name === "workflows",
      run: () => navigate("/workflows"),
    },
    // The cloud's pages: a computer's Buff Code has none.
    results: null,
    files: null,
    phone: {
      icon: Smartphone,
      label: t("Phone"),
      command: OPEN.phone,
      action: "buff-phone-open",
      current: settings && tab === "phone",
      run: () => surface.open("phone"),
    },
    settings: {
      icon: Settings,
      label: i18n.t("sidebar.settings"),
      command: "settings.open",
      action: "buff-settings-open",
      current: settings && tab !== "phone",
      run: () => surface.open(),
    },
    newChat: {
      icon: SquarePen,
      label: i18n.t("command.session.new"),
      command: "tab.new",
      action: "vertical-tabs-new-session",
      run: actions.openNewTab,
    },
  }
  const keys = (command: string) => {
    const keybind = commands.keybind(command)
    if (!keybind) return undefined
    return formatKeybindParts(keybind, (key: KeyLabel) => i18n.t(key)).map((part) => <Kbd key={part}>{part}</Kbd>)
  }
  return (
    <aside
      data-slot="vertical-tabs-sidebar"
      className="relative flex h-full min-h-0 shrink-0 flex-col"
      style={{ width }}
    >
      <ResizeHandle
        data-component="resize-handle"
        direction="horizontal"
        size={width}
        min={200}
        max={520}
        onResize={setWidth}
        aria-label={t("Resize the sidebar")}
        className="absolute inset-y-0 end-0 z-20"
      />
      {/* macOS draws its traffic lights here, the native titlebar being hidden: the strip moves the window. */}
      {clearance !== undefined && (
        <div className="min-h-7 w-full shrink-0" style={{ height: clearance }} data-drag-region="" />
      )}
      <SidebarFrame
        brand={
          // The mark at the top opens a new chat, on every client.
          <Tooltip content={i18n.t("command.session.new")} side="bottom">
            <button
              type="button"
              data-action="buff-brand-new-chat"
              aria-label={`Buff Code: ${i18n.t("command.session.new")}`}
              className="flex items-center gap-2 border-0 bg-transparent p-0 text-inherit"
              onClick={actions.openNewTab}
            >
              <SidebarBrand mark={<BrandMark size={28} />}>Buff Code</SidebarBrand>
            </button>
          </Tooltip>
        }
        action={
          <Tooltip content={i18n.t("command.sidebar.toggle")} side="bottom">
            <IconButton
              icon={PanelLeftClose}
              data-action="buff-sidebar-fold"
              aria-label={i18n.t("command.sidebar.toggle")}
              size="sm"
              onClick={() => commands.trigger("sidebar.toggle")}
            />
          </Tooltip>
        }
      >
        <SidebarSection>
          <Nav label={t("Menu")} density="pointer">
            {MENU.map((item) => {
              const row = rows[item]
              if (!row) return null
              return (
                <NavItem
                  key={item}
                  icon={row.icon}
                  data-titlebar-tab-action
                  data-action={row.action}
                  current={row.current ?? false}
                  end={keys(row.command)}
                  onClick={row.run}
                >
                  {row.label}
                </NavItem>
              )
            })}
          </Nav>
        </SidebarSection>
        {props.sessions}
        {update && (
          <div data-slot="vertical-tabs-footer" className="mt-2 flex w-full shrink-0 flex-col">
            <UpdateButton vertical />
          </div>
        )}
      </SidebarFrame>
    </aside>
  )
}

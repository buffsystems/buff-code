// The session screen's own commands (#584), registered while a session shows — the Solid
// useSessionCommands' session, project, MCP and permission commands: a new session, compact,
// export, copy the session's and the project's id, the MCPs dialog and auto-accept of permissions.
// The panes, the composer and the timeline register theirs from their own folders.

import { ChatConnectionsDialog } from "./chat-connections-dialog"
import { fetchSessionExport, saveSessionExport, sessionExportFilename } from "@opencode/app/react-reuse/session-export"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { BuffFeatures } from "@opencode/schema/buff-features"
import { formatServerError } from "@opencode/app/react-reuse/server-errors"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { MemoryDialog } from "../buff/settings/memory/dialog"
import { at } from "../buff/settings/rpc"
import { useCommandRegistration, useCommands } from "../commands/provider"
import { useDialog } from "../dialog/dialogs"
import { McpDialog } from "../providers/connect/mcp-dialog"
import { useI18n } from "../i18n/provider"
import { useServerData } from "../react/core"
import { showToast } from "../shell/notifications/toast"
import { useSettings, useSettingsModel } from "../shell/settings-context"
import { useSession } from "./context"
import { ShareDialog } from "./share/share-dialog"

export const CHAT_CONNECTIONS_COMMAND = "chat.connections"

export function useSessionCommands() {
  const i18n = useI18n()
  const commands = useCommands()
  const session = useSession()
  const settings = useSettingsModel()
  const autoApprove = useSettings((value) => value.permissions.autoApprove)
  const info = useServerData(session.server, (state) => state.session.info[session.sessionID])
  const projectID = info?.projectID
  const directory = info?.location.directory
  const dialog = useDialog()
  const messages = useServerData(session.server, (state) => state.session.message[session.sessionID]?.length ?? 0)
  const claude = useServerData(
    session.server,
    (state) => state.session.info[session.sessionID]?.model?.providerID === BuffClaudeCode.PROVIDER,
  )
  const sessionCategory = i18n.t("command.category.session")

  const copy = async (value: string, failed: { title: string; description: string }) => {
    try {
      await navigator.clipboard.writeText(value)
      showToast({ variant: "success", icon: true, title: i18n.t("common.copied"), description: value })
    } catch (cause) {
      showToast({
        variant: "error",
        title: failed.title,
        description: cause instanceof Error ? cause.message : failed.description,
      })
    }
  }

  const exportSession = async () => {
    try {
      const data = await fetchSessionExport({ sessionID: session.sessionID, api: session.server.api() })
      const filename = sessionExportFilename(data.info)
      if (!(await saveSessionExport(filename, data, {}))) return
      showToast({
        variant: "success",
        icon: true,
        title: i18n.t("toast.session.export.success.title"),
        description: i18n.t("toast.session.export.success.description", { filename }),
      })
    } catch (cause) {
      showToast({
        variant: "error",
        title: i18n.t("toast.session.export.failed.title"),
        description: cause instanceof Error ? cause.message : i18n.t("toast.session.export.failed.description"),
      })
    }
  }

  const pauseMemory = async () => {
    const rpc = session.server.api().rpc(BuffMemory.Rpc)
    try {
      const now = await rpc.pause({ sessionID: session.sessionID }, at(directory))
      const next = await rpc.pause({ sessionID: session.sessionID, paused: !now.paused }, at(directory))
      showToast({ title: i18n.buff.t("Memory"), description: next.message })
    } catch (cause) {
      showToast({
        variant: "error",
        title: i18n.buff.t("Memory"),
        description: formatServerError(cause, undefined, i18n.buff.t("Could not save.")),
      })
    }
  }

  const toggleAutoAccept = () => {
    const active = !autoApprove
    settings.permissions({ autoApprove: active })
    showToast({
      title: i18n.t(active ? "toast.permissions.autoaccept.on.title" : "toast.permissions.autoaccept.off.title"),
      description: i18n.t(
        active ? "toast.permissions.autoaccept.on.description" : "toast.permissions.autoaccept.off.description",
      ),
    })
  }

  useCommandRegistration("session", () => [
    {
      id: "session.new",
      title: i18n.t("command.session.new"),
      category: sessionCategory,
      keybind: "mod+shift+s",
      slash: "new",
      onSelect: (source) => commands.trigger("tab.new", source),
    },
    {
      id: "session.compact",
      title: i18n.t("command.session.compact"),
      description: i18n.t("command.session.compact.description"),
      category: sessionCategory,
      slash: "compact",
      // Claude Code (#1174) keeps and shortens its conversation itself.
      disabled: messages === 0 || claude,
      onSelect: () => void session.server.api().session.compact({ sessionID: session.sessionID }),
    },
    ...(BuffFeatures.sessionTransfer
      ? [
          {
            id: "session.export",
            title: i18n.t("command.session.export"),
            description: i18n.t("command.session.export.description"),
            category: sessionCategory,
            slash: "export",
            onSelect: () => void exportSession(),
          },
        ]
      : []),
    // Buff (#817): a public link to this dialog at the gateway.
    {
      id: "session.share",
      title: i18n.buff.t("Share…"),
      description: i18n.buff.t("A public link to this chat, with a password and an expiry if you like"),
      category: sessionCategory,
      slash: "share",
      disabled: messages === 0,
      onSelect: () =>
        dialog.show((close) => <ShareDialog server={session.server} sessionID={session.sessionID} onClose={close} />),
    },
    // Buff (#1137, spec §6.12): the memory and instruction files of this chat's project.
    {
      id: "buff.memory",
      title: i18n.buff.t("Memory: files and the switch"),
      description: i18n.buff.t("Memory and instruction files, the memory folder and the switch for all memory"),
      category: sessionCategory,
      slash: "memory",
      onSelect: () =>
        dialog.show((close) => <MemoryDialog server={session.server} directory={directory} onClose={close} />),
    },
    // Buff (#1137, spec §5.1.1): memory paused in this chat, or back; not sent to the model.
    {
      id: "buff.pause-memory",
      title: i18n.buff.t("Pause or resume memory in this chat"),
      category: sessionCategory,
      slash: "pause-memory",
      // Buff Code's memory does not reach a chat Claude Code runs (#1174): nothing to pause.
      disabled: claude,
      onSelect: () => void pauseMemory(),
    },
    {
      id: "session.copyID",
      title: i18n.t("command.session.copyID"),
      category: sessionCategory,
      onSelect: () =>
        void copy(session.sessionID, {
          title: i18n.t("toast.session.copyID.failed.title"),
          description: i18n.t("toast.session.copyID.failed.description"),
        }),
    },
    {
      id: "project.copyID",
      title: i18n.t("command.project.copyID"),
      category: i18n.t("command.category.project"),
      disabled: !projectID,
      onSelect: () =>
        projectID &&
        void copy(projectID, {
          title: i18n.t("toast.project.copyID.failed.title"),
          description: i18n.t("toast.project.copyID.failed.description"),
        }),
    },
    {
      id: "mcp.toggle",
      title: i18n.t("command.mcp.toggle"),
      description: i18n.t("command.mcp.toggle.description"),
      category: i18n.t("command.category.mcp"),
      keybind: "mod+;",
      slash: "mcp",
      disabled: !directory,
      onSelect: () =>
        directory &&
        dialog.show((close) => <McpDialog server={session.server} directory={directory} onClose={close} />),
    },
    {
      // #972 (R13-07): a connection out of this chat only.
      id: CHAT_CONNECTIONS_COMMAND,
      title: i18n.buff.t("Connections in this chat"),
      description: i18n.buff.t("Turn a connection off for this chat only"),
      category: i18n.t("command.category.mcp"),
      slash: "connections",
      // A helper's chat follows the chat that started it: the switch is there.
      disabled: !directory || !!info?.parentID,
      onSelect: () =>
        directory &&
        dialog.show((close) => (
          <ChatConnectionsDialog
            server={session.server}
            directory={directory}
            sessionID={session.sessionID}
            onClose={close}
          />
        )),
    },
    {
      id: "permissions.autoaccept",
      title: i18n.t(autoApprove ? "command.permissions.autoaccept.disable" : "command.permissions.autoaccept.enable"),
      category: i18n.t("command.category.permissions"),
      keybind: "mod+shift+a",
      onSelect: toggleAutoAccept,
    },
  ])
}

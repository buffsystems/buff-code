// Memory in settings and /memory (#446, #1137, spec §6.12), top to bottom: what memory is and its
// switch, the memory folder, the size warnings of the instruction files, the files from outside the
// project and the decision on them, and the memory and instruction files themselves.

import "../settings.css"
import "./memory.css"
import { Button, Switch } from "@buff/ui/react"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryView } from "@opencode/schema/buff-memory-view"
import { FolderOpen } from "lucide-react"
import type { Server } from "../../../core/servers"
import { useI18n } from "../../../i18n/provider"
import { useOptionalPlatform } from "../../../platform/context"
import { showToast } from "../../../shell/notifications/toast"
import { Problem } from "../kit"
import { useMemoryController, type MemoryController } from "./controller"
import { MemoryFiles } from "./files"
import { MemoryImports } from "./imports"

export function MemoryFolder(props: { controller: MemoryController; project: boolean }) {
  const t = useI18n().buff.t
  const platform = useOptionalPlatform()
  const notes = props.controller.state.list.notes
  const folder = BuffMemoryView.memoryFolder(props.project ? notes : notes && { account: notes.account })
  if (!folder) return null
  const open = async () => {
    if (platform?.openPath) return platform.openPath(folder).catch(() => undefined)
    // A browser cannot open a folder of the machine: the path goes to the clipboard.
    await navigator.clipboard.writeText(folder).catch(() => undefined)
    showToast({ title: t("The folder's path is copied"), description: folder })
  }
  return (
    <div>
      <Button variant="ghost" size="sm" data-action="buff-memory-folder" title={folder} onClick={() => void open()}>
        <FolderOpen aria-hidden className="size-4" />
        {t("Open the memory folder")}
      </Button>
    </div>
  )
}

export function MemoryWarnings(props: { controller: MemoryController }) {
  const t = useI18n().buff.t
  const warnings = BuffMemoryView.sizeWarnings(props.controller.state.list.warnings)
  if (warnings.length === 0) return null
  return (
    <div className="buff-memory-warnings" role="status" data-component="buff-memory-warnings">
      <span className="settings-section-title">{t("Warnings")}</span>
      {warnings.map((item, index) => (
        <span key={index} className="buff-memory-warning">
          {BuffMemoryView.warning(item, t)}
        </span>
      ))}
    </div>
  )
}

/** `scopes` — whose memory is shown here. */
export function BuffMemorySection(props: { server: Server; directory?: string; scopes: readonly BuffMemory.Scope[] }) {
  const t = useI18n().buff.t
  const controller = useMemoryController(props.server, props.directory)
  return (
    <div className="flex flex-col gap-6" data-component="buff-memory-section">
      <div className="flex items-start justify-between gap-4">
        <span className="ui-note">{t(BuffMemory.ABOUT)}</span>
        <label className="flex shrink-0 items-center gap-2 text-sm" data-action="buff-memory-all">
          <Switch checked={controller.enabled} onCheckedChange={(enabled) => void controller.enable(enabled)} />
          {t("Memory")}
        </label>
      </div>
      <MemoryFolder controller={controller} project={props.scopes.includes("project")} />
      <Problem text={controller.problem} />
      {/* The size warnings are about a project's chats: /memory of a chat shows them. */}
      {props.scopes.includes("project") && <MemoryWarnings controller={controller} />}
      <MemoryImports controller={controller} />
      <MemoryFiles controller={controller} scopes={props.scopes} />
    </div>
  )
}

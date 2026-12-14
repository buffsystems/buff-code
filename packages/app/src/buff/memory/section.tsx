import { For, Show, type Accessor } from "solid-js"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryView } from "@opencode/schema/buff-memory-view"
import { Button } from "@opencode/ui/button"
import { Switch } from "@opencode/ui/switch"
import { usePlatform } from "@/runtime/platform/platform"
import { showToast } from "@/shell/notifications/toast"
import { useBuffText } from "../i18n"
import { Problem } from "../settings-kit"
import { createMemoryController, type MemoryController } from "./controller"
import { MemoryFiles } from "./files"
import { MemoryImports } from "./imports"
import "./memory.css"

/**
 * Память в настройках и /memory (#446, #1137, §6.12), сверху вниз: что такое память и её
 * выключатель, папка памяти, предупреждения о размере файлов инструкций, файлы извне проекта и
 * решение о них, сами файлы памяти и инструкций. `scopes` — чью память показывать.
 */

function MemoryFolder(props: { controller: MemoryController; project: boolean }) {
  const { t } = useBuffText()
  const platform = usePlatform()
  const folder = () => {
    const notes = props.controller.state().list.notes
    return BuffMemoryView.memoryFolder(props.project ? notes : notes && { account: notes.account })
  }
  const open = async (path: string) => {
    if (platform.openPath) return platform.openPath(path).catch(() => undefined)
    // Браузер не открывает папку машины: путь уходит в буфер обмена.
    await navigator.clipboard.writeText(path).catch(() => undefined)
    showToast({ title: t("The folder's path is copied"), description: path })
  }
  return (
    <Show when={folder()}>
      {(path) => (
        <div>
          <Button
            size="small"
            variant="ghost"
            icon="folder"
            data-action="buff-memory-folder"
            title={path()}
            onClick={() => void open(path())}
          >
            {t("Open the memory folder")}
          </Button>
        </div>
      )}
    </Show>
  )
}

function MemoryWarnings(props: { controller: MemoryController }) {
  const { t } = useBuffText()
  const warnings = () => BuffMemoryView.sizeWarnings(props.controller.state().list.warnings)
  return (
    <Show when={warnings().length > 0}>
      <div class="buff-memory-warnings" role="status" data-component="buff-memory-warnings">
        <span class="settings-extension-heading text-13-medium">{t("Warnings")}</span>
        <For each={warnings()}>{(item) => <span class="buff-memory-warning">{BuffMemoryView.warning(item, t)}</span>}</For>
      </div>
    </Show>
  )
}

export function BuffMemorySection(props: {
  directory: Accessor<string | undefined>
  scopes: readonly BuffMemory.Scope[]
}) {
  const controller = createMemoryController(props.directory)
  const { t } = useBuffText()
  return (
    <div class="flex flex-col gap-6" data-component="buff-memory-section">
      <div class="flex items-start justify-between gap-4">
        <span class="text-13-regular text-v2-text-text-muted">{t(BuffMemory.ABOUT)}</span>
        <Switch
          checked={controller.enabled()}
          data-action="buff-memory-all"
          onChange={(enabled) => void controller.enable(enabled)}
        >
          {t("Memory")}
        </Switch>
      </div>
      <MemoryFolder controller={controller} project={props.scopes.includes("project")} />
      <Problem text={controller.problem()} />
      {/* Предупреждения о размере — о чатах проекта: их показывает /memory чата. */}
      <Show when={props.scopes.includes("project")}>
        <MemoryWarnings controller={controller} />
      </Show>
      <MemoryImports controller={controller} />
      <MemoryFiles controller={controller} scopes={props.scopes} />
    </div>
  )
}

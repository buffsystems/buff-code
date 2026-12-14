import { createEffect, For, Show, type Accessor } from "solid-js"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryView } from "@opencode/schema/buff-memory-view"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { useServerSDK } from "@/runtime/server/client"
import { SettingsList } from "@/settings/list"
import { useBuffText } from "../i18n"
import type { MemoryController } from "./controller"
import "./memory.css"

/**
 * Файлы, которые инструкции проекта подключают извне (#1137, §6.4): когда такой проект открыт
 * впервые, диалог перечисляет их и спрашивает один раз — разрешить или нет; до решения модель их не
 * читает. /memory показывает решение и даёт его изменить.
 */

type Decision = "approved" | "declined"

function Paths(props: { paths: readonly string[] }) {
  return <For each={props.paths}>{(path) => <span class="settings-extension-name truncate font-mono">{path}</span>}</For>
}

export function ImportsDialog(props: { paths: readonly string[]; onChoice: (decision: Decision) => void }) {
  const { t } = useBuffText()
  return (
    <Dialog>
      <DialogHeader>
        <DialogTitle>{t("Files from outside the project")}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <div class="buff-memory-dialog flex flex-col gap-2" data-component="buff-memory-imports-dialog">
          <span>{t("The project's instructions import these files from outside it. Allow the model to read them?")}</span>
          <Paths paths={props.paths} />
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" data-action="buff-memory-imports-decline" onClick={() => props.onChoice("declined")}>
          {t("Do not allow")}
        </Button>
        <Button variant="contrast" data-action="buff-memory-imports-allow" onClick={() => props.onChoice("approved")}>
          {t("Allow")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

// Проект спрашивается один раз, пока окно открыто: ответ или закрытый диалог — и больше не спрашивается.
// Диалог, который сменил другой диалог (вход в Buff при запуске), — не ответ: спросится, когда тот закроют.
const asked = new Set<string>()
const asking = new Set<string>()

/** Спросить о файлах извне, когда проект открыт, они ждут решения и другого диалога нет. */
export function createMemoryImportsApproval(directory: Accessor<string | undefined>) {
  const sdk = useServerSDK()
  const dialog = useDialog()
  createEffect(() => {
    const value = directory()
    if (!value || sdk.connection.status() !== "connected" || dialog.active) return
    if (asked.has(value) || asking.has(value)) return
    asking.add(value)
    const rpc = sdk.api.rpc(BuffMemory.Rpc)
    const at = { location: { directory: value } }
    void rpc
      .imports({}, at)
      .then((imports) => {
        if (imports.state !== "pending") return asked.add(value)
        void dialog.show(
          () => (
            <ImportsDialog
              paths={imports.paths}
              onChoice={(decision) => {
                dialog.close()
                void rpc.imports({ decision }, at).catch(() => undefined)
              }}
            />
          ),
          () => asked.add(value),
        )
      })
      .catch(() => undefined)
      .finally(() => asking.delete(value))
  })
}

/** В /memory: файлы, что о них решено, и как это изменить. */
export function MemoryImports(props: { controller: MemoryController }) {
  const { t } = useBuffText()
  const imports = () => {
    const now = props.controller.state().imports
    return now && now.state !== "none" ? { ...now, state: now.state } : undefined
  }
  const decide = (decision: Decision) => void props.controller.decide(decision)
  return (
    <Show when={imports()}>
      {(now) => (
        <div class="settings-section" data-component="buff-memory-imports" data-state={now().state}>
          <span class="settings-extension-heading text-13-medium">{t("Files from outside the project")}</span>
          <SettingsList variant="catalog">
            <div class="settings-extension-row">
              <div class="buff-kit-copy">
                <span class="buff-kit-note">
                  {t("The project's instructions import these files from outside it.")}{" "}
                  {BuffMemoryView.importsNote(now().state, t)}
                </span>
                <Paths paths={now().paths} />
              </div>
              <div class="flex shrink-0 items-center gap-1">
                <Show when={now().state !== "approved"}>
                  <Button
                    size="small"
                    variant="contrast"
                    data-action="buff-memory-imports-allow"
                    onClick={() => decide("approved")}
                  >
                    {t("Allow")}
                  </Button>
                </Show>
                <Show when={now().state !== "declined"}>
                  <Button
                    size="small"
                    variant="neutral"
                    data-action="buff-memory-imports-decline"
                    onClick={() => decide("declined")}
                  >
                    {t("Do not allow")}
                  </Button>
                </Show>
              </div>
            </div>
          </SettingsList>
        </div>
      )}
    </Show>
  )
}

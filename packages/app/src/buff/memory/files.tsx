import { createMemo, createSignal, For, Show } from "solid-js"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryView } from "@opencode/schema/buff-memory-view"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { Switch } from "@opencode/ui/switch"
import { TextField } from "@opencode/ui/text-field"
import { formatServerError } from "@/runtime/server/errors"
import { SettingsList } from "@/settings/list"
import { showToast } from "@/shell/notifications/toast"
import { useBuffText } from "../i18n"
import { FormBody, Hint, Problem } from "../settings-kit"
import type { MemoryController as Controller } from "./controller"

/**
 * Память в настройках и /memory (#446, #1137, §6.12): файлы памяти и инструкций пользователя и
 * проекта — файлы инструкций, подключённые ими файлы и правила, оба оглавления памяти. Видно, когда
 * каждый изменён и что это за файл; текст правится на месте; выключатель есть у каждого файла.
 * Выбранный файл, которого ещё нет, сначала создаётся.
 */

function MemoryDialog(props: { controller: Controller; file: BuffMemory.File; text: string }) {
  const dialog = useDialog()
  const { t } = useBuffText()
  const [text, setText] = createSignal(props.text)
  const [problem, setProblem] = createSignal<string>()
  const [saving, setSaving] = createSignal(false)
  const done = () => dialog.close()
  const save = async () => {
    setSaving(true)
    await props.controller.write(props.file, text()).then(
      () => done(),
      (error: unknown) => setProblem(formatServerError(error, undefined, t("Could not save."))),
    )
    setSaving(false)
  }
  return (
    <Dialog size="large">
      <DialogHeader>
        <DialogTitle>{BuffMemory.scopeTitle(props.file.scope, t)}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <FormBody name="buff-memory-form">
          <TextField
            multiline
            label={props.file.path}
            class="buff-kit-area buff-kit-area--page font-mono"
            placeholder={`${t("# Project rules")}\n\n- ${t("Run tests with make test")}\n- ${t("Write commits in English")}`}
            value={text()}
            onChange={(value) => {
              setText(value)
              setProblem(undefined)
            }}
          />
          <Hint>{t("Plain text in Markdown. The model gets it at the start of the next chat.")}</Hint>
          <Problem text={problem()} />
        </FormBody>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" onClick={done}>
          {t("Cancel")}
        </Button>
        <Button variant="contrast" data-action="buff-memory-save" disabled={saving()} onClick={() => void save()}>
          {t("Save")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

function MemoryRow(props: { file: BuffMemory.File; controller: Controller; now: number }) {
  const dialog = useDialog()
  const { t } = useBuffText()
  const cannot = (error: unknown) => {
    showToast({ title: t("Memory"), description: formatServerError(error, undefined, t("Could not open the file.")) })
    return undefined
  }
  const edit = async () => {
    const file = props.file
    // Файла ещё нет — он создаётся; оглавление памяти создаёт само хранилище.
    if (!file.exists && !file.notes && (await props.controller.write(file, "").then(() => true, cannot)) !== true)
      return
    const stored = await props.controller.read(file).catch(cannot)
    if (stored)
      void dialog.push(() => <MemoryDialog controller={props.controller} file={props.file} text={stored.text} />)
  }
  const active = () => props.file.exists && props.file.enabled && props.controller.enabled()
  return (
    <div
      class="settings-extension-row"
      data-component="buff-memory-row"
      data-scope={props.file.scope}
      data-kind={props.file.notes ? "index" : (props.file.kind ?? "own")}
    >
      <div class="settings-extension-lead">
        <div class="buff-kit-copy" classList={{ "opacity-60": !active() }}>
          <span class="settings-extension-name truncate font-mono">{props.file.path}</span>
          <span class="buff-kit-note">
            {[
              BuffMemoryView.fileKind(props.file, t),
              BuffMemory.note(props.file, props.controller.enabled(), props.now, t),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <Button size="small" variant="ghost" data-action="buff-memory-edit" onClick={() => void edit()}>
          {t(props.file.exists ? "Edit" : "Create")}
        </Button>
        <Show when={props.file.exists}>
          <Switch
            checked={props.file.enabled}
            disabled={!props.controller.enabled()}
            onChange={(enabled) => void props.controller.enable(enabled, props.file)}
            hideLabel
          >
            {props.file.path}
          </Switch>
        </Show>
      </div>
    </div>
  )
}

/** Файлы по владельцам: пользователя во всех проектах и проекта. */
export function MemoryFiles(props: { controller: Controller; scopes: readonly BuffMemory.Scope[] }) {
  const { t } = useBuffText()
  const groups = createMemo(() =>
    props.scopes
      .map((scope) => ({
        scope,
        files: props.controller.files().filter((file) => file.scope === scope),
      }))
      .filter((group) => group.files.length > 0),
  )
  // «5 мин назад» считается от момента показа списка.
  const now = createMemo(() => (props.controller.files(), Date.now()))
  return (
    <For each={groups()}>
      {(group) => (
        <div class="settings-section" data-component="buff-memory-files" data-scope={group.scope}>
          <span class="settings-extension-heading text-13-medium">{BuffMemory.scopeTitle(group.scope, t)}</span>
          <SettingsList variant="catalog">
            <For each={group.files}>
              {(file) => <MemoryRow file={file} controller={props.controller} now={now()} />}
            </For>
          </SettingsList>
        </div>
      )}
    </For>
  )
}

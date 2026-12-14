// Memory in settings and /memory (#446, #1137, spec §6.12): the memory and instruction files of the
// user and of the project — the instruction files, the files they import and the rules, and the two
// memory indexes. When each changed, its text edited in place and a switch per file. Selecting a
// file that does not exist yet creates it first.

import { Button, Field, Panel, Switch, Textarea } from "@buff/ui/react"
import { formatServerError } from "@opencode/app/react-reuse/server-errors"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryView } from "@opencode/schema/buff-memory-view"
import { useMemo, useState } from "react"
import { useDialog } from "../../../dialog/dialogs"
import { useI18n } from "../../../i18n/provider"
import { showToast } from "../../../shell/notifications/toast"
import { FormDialog, Problem } from "../kit"
import type { MemoryController as Controller } from "./controller"

function MemoryDialog(props: { controller: Controller; file: BuffMemory.File; text: string; onClose: () => void }) {
  const t = useI18n().buff.t
  const [text, setText] = useState(props.text)
  const [problem, setProblem] = useState<string>()
  const [saving, setSaving] = useState(false)
  const save = async () => {
    setSaving(true)
    await props.controller
      .write(props.file, text)
      .then(props.onClose, (error: unknown) => setProblem(formatServerError(error, undefined, t("Could not save."))))
    setSaving(false)
  }
  return (
    <FormDialog
      title={BuffMemory.scopeTitle(props.file.scope, t)}
      name="buff-memory-form"
      action={t("Save")}
      actionTarget="buff-memory-save"
      busy={saving}
      onClose={props.onClose}
      onSubmit={() => void save()}
    >
      <Field
        label={props.file.path}
        hint={t("Plain text in Markdown. The model gets it at the start of the next chat.")}
      >
        <Textarea
          rows={16}
          className="font-mono"
          value={text}
          placeholder={`${t("# Project rules")}\n\n- ${t("Run tests with make test")}\n- ${t("Write commits in English")}`}
          onChange={(event) => {
            setText(event.currentTarget.value)
            setProblem(undefined)
          }}
        />
      </Field>
      <Problem text={problem} />
    </FormDialog>
  )
}

function MemoryRow(props: { file: BuffMemory.File; controller: Controller; now: number }) {
  const t = useI18n().buff.t
  const dialog = useDialog()
  const file = props.file
  const active = file.exists && file.enabled && props.controller.enabled
  const cannot = (error: unknown) => {
    showToast({ title: t("Memory"), description: formatServerError(error, undefined, t("Could not open the file.")) })
    return undefined
  }
  const edit = async () => {
    // A file that is not there yet is created first; a memory index is made by the store itself.
    if (!file.exists && !file.notes && (await props.controller.write(file, "").then(() => true, cannot)) !== true)
      return
    const stored = await props.controller.read(file).catch(cannot)
    if (!stored) return
    dialog.show((close) => (
      <MemoryDialog controller={props.controller} file={file} text={stored.text} onClose={close} />
    ))
  }
  return (
    <div
      className="buff-settings-row"
      data-component="buff-memory-row"
      data-scope={file.scope}
      data-kind={file.notes ? "index" : (file.kind ?? "own")}
    >
      <div className="buff-settings-lead">
        <div className={active ? "buff-settings-copy" : "buff-settings-copy opacity-60"}>
          <span className="buff-settings-name truncate font-mono">{file.path}</span>
          <span className="buff-settings-note">
            {[BuffMemoryView.fileKind(file, t), BuffMemory.note(file, props.controller.enabled, props.now, t)]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button variant="ghost" size="sm" data-action="buff-memory-edit" onClick={() => void edit()}>
          {t(file.exists ? "Edit" : "Create")}
        </Button>
        {file.exists && (
          <Switch
            aria-label={file.path}
            checked={file.enabled}
            disabled={!props.controller.enabled}
            onCheckedChange={(enabled) => void props.controller.enable(enabled, file)}
          />
        )}
      </div>
    </div>
  )
}

/** The files by owner: the user's in all projects, then the project's. */
export function MemoryFiles(props: { controller: Controller; scopes: readonly BuffMemory.Scope[] }) {
  const t = useI18n().buff.t
  const controller = props.controller
  // «5 min ago» counts from when the list was shown.
  const now = useMemo(() => Date.now(), [controller.files])
  const groups = props.scopes
    .map((scope) => ({ scope, files: controller.files.filter((file) => file.scope === scope) }))
    .filter((group) => group.files.length > 0)
  return (
    <>
      {groups.map((group) => (
        <div key={group.scope} className="settings-section" data-component="buff-memory-files" data-scope={group.scope}>
          <span className="settings-section-title">{BuffMemory.scopeTitle(group.scope, t)}</span>
          <Panel data-component="settings-list" data-variant="catalog">
            {group.files.map((file) => (
              <MemoryRow key={file.path} file={file} controller={controller} now={now} />
            ))}
          </Panel>
        </div>
      ))}
    </>
  )
}

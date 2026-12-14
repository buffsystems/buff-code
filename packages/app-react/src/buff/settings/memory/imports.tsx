// Files a project's instructions import from outside it (#1137, spec §6.4): the first time such a
// project is opened, a dialog lists them and asks once — allow or not; until then the model does
// not read them. /memory shows the decision again and can change it.

import { Button, Dialog, DialogBody, DialogFooter, Panel } from "@buff/ui/react"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryView } from "@opencode/schema/buff-memory-view"
import { useEffect } from "react"
import type { Server } from "../../../core/servers"
import { useDialog } from "../../../dialog/dialogs"
import { useI18n } from "../../../i18n/provider"
import { at } from "../rpc"
import type { MemoryController } from "./controller"

type Decision = "approved" | "declined"

function Paths(props: { paths: readonly string[] }) {
  return (
    <>
      {props.paths.map((path) => (
        <span key={path} className="buff-settings-name truncate font-mono">
          {path}
        </span>
      ))}
    </>
  )
}

export function ImportsDialog(props: { paths: readonly string[]; onChoice: (decision: Decision | undefined) => void }) {
  const i18n = useI18n()
  const t = i18n.buff.t
  return (
    <Dialog
      open
      title={t("Files from outside the project")}
      closeLabel={i18n.t("common.close")}
      onOpenChange={(open) => !open && props.onChoice(undefined)}
    >
      <DialogBody>
        <div className="flex flex-col gap-2" data-component="buff-memory-imports-dialog">
          <span>{t("The project's instructions import these files from outside it. Allow the model to read them?")}</span>
          <Paths paths={props.paths} />
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" data-action="buff-memory-imports-decline" onClick={() => props.onChoice("declined")}>
          {t("Do not allow")}
        </Button>
        <Button variant="primary" data-action="buff-memory-imports-allow" onClick={() => props.onChoice("approved")}>
          {t("Allow")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

// A project is asked about once while the window runs; closing the dialog leaves the decision open.
const asked = new Set<string>()

/** Ask about a project's outside imports when it is opened and they wait for a decision. */
export function useMemoryImportsApproval(server: Server, directory: string | undefined) {
  const dialog = useDialog()
  useEffect(() => {
    if (!directory) return
    const key = `${server.key}:${directory}`
    if (asked.has(key)) return
    asked.add(key)
    const rpc = server.api().rpc(BuffMemory.Rpc)
    void rpc
      .imports({}, at(directory))
      .then((imports) => {
        if (imports.state !== "pending") return
        dialog.show((close) => (
          <ImportsDialog
            paths={imports.paths}
            onChoice={(decision) => {
              close()
              if (decision) void rpc.imports({ decision }, at(directory)).catch(() => undefined)
            }}
          />
        ))
      })
      .catch(() => asked.delete(key))
  }, [server, directory, dialog])
}

/** In /memory: the files, what was decided, and the way to change it. */
export function MemoryImports(props: { controller: MemoryController }) {
  const t = useI18n().buff.t
  const imports = props.controller.state.imports
  if (!imports || imports.state === "none") return null
  return (
    <div className="settings-section" data-component="buff-memory-imports" data-state={imports.state}>
      <span className="settings-section-title">{t("Files from outside the project")}</span>
      <Panel data-component="settings-list" data-variant="catalog">
        <div className="buff-settings-row">
          <div className="buff-settings-copy">
            <span className="buff-settings-note">
              {t("The project's instructions import these files from outside it.")}{" "}
              {BuffMemoryView.importsNote(imports.state, t)}
            </span>
            <Paths paths={imports.paths} />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {imports.state !== "approved" && (
              <Button
                size="sm"
                variant="primary"
                data-action="buff-memory-imports-allow"
                onClick={() => void props.controller.decide("approved")}
              >
                {t("Allow")}
              </Button>
            )}
            {imports.state !== "declined" && (
              <Button
                size="sm"
                data-action="buff-memory-imports-decline"
                onClick={() => void props.controller.decide("declined")}
              >
                {t("Do not allow")}
              </Button>
            )}
          </div>
        </div>
      </Panel>
    </div>
  )
}

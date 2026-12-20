// Claude Code beside the composer (#1174): in a chat one of its models runs, the busiest limit
// window of the plan — or that the sign-in is gone or about to expire. A press opens the state in
// full. The usage is read again after every turn: Claude Code tells it with each answer.

import { Button, Dialog, DialogBody, DialogFooter } from "@buff/ui/react"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { useEffect, useRef } from "react"
import type { Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { useI18n } from "../../i18n/provider"
import { useServerData } from "../../react/core"
import { ClaudeCodeState, useClaudeCode } from "./section"
import "../bar.css"

const AFTER_TURN_MS = 3_000

function ClaudeCodeDialog(props: { server: Server; directory: string; onClose: () => void }) {
  const t = useI18n().buff.t
  const claude = useClaudeCode(props.server, props.directory || undefined, false)
  return (
    <Dialog
      open
      size="md"
      onOpenChange={(open) => !open && props.onClose()}
      title="Claude Code"
      closeLabel={t("Close")}
    >
      <DialogBody>
        <div className="flex flex-col gap-3" data-component="claude-code-dialog">
          {claude.status && <ClaudeCodeState status={claude.status} />}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button data-action="claude-code-refresh" onClick={() => void claude.refresh().catch(() => undefined)}>
          {t("Refresh")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

export function ClaudeCodeChip(props: { server: Server; directory: string; sessionID?: string }) {
  const session = useServerData(props.server, (data) =>
    props.sessionID ? data.session.info[props.sessionID] : undefined,
  )
  if (session?.model?.providerID !== BuffClaudeCode.PROVIDER) return null
  return <Chip server={props.server} directory={props.directory} spent={session.tokens.input + session.tokens.output} />
}

function Chip(props: { server: Server; directory: string; spent: number }) {
  const t = useI18n().buff.t
  const dialog = useDialog()
  const claude = useClaudeCode(props.server, props.directory || undefined, false)
  const recheck = useRef(claude.recheck)
  recheck.current = claude.recheck
  const seen = useRef(props.spent)
  useEffect(() => {
    if (props.spent === seen.current) return
    seen.current = props.spent
    const later = setTimeout(() => void recheck.current(), AFTER_TURN_MS)
    return () => clearTimeout(later)
  }, [props.spent])
  const status = claude.status
  if (!status) return null
  const soon = BuffClaudeCode.expiresSoon(status, Date.now())
  const label = BuffClaudeCode.chatLabel(status, Date.now(), t)
  if (!label) return null
  const busiest = Math.max(0, ...status.windows.map((window) => window.usedPct))
  return (
    <button
      type="button"
      className="composer-chip buff-balance"
      data-component="claude-code-chip"
      data-state={status.state !== "signed-in" || busiest >= 100 ? "exhausted" : soon || busiest >= 90 ? "low" : "ok"}
      title={t("Limits of the Claude Code plan")}
      onClick={() =>
        dialog.show((close) => <ClaudeCodeDialog server={props.server} directory={props.directory} onClose={close} />)
      }
    >
      {label}
    </button>
  )
}

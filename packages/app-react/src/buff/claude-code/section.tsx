// Claude Code in the providers settings (#1174): whether it is installed and signed in, by what and
// until when, the limits of its plan, and its sessions running on this computer outside Buff Code —
// to continue one as a chat or to stop it. The provider is always shown here, also while Claude
// Code is missing, so the person sees why its models are not in the list. No sign-in is offered:
// one signs in to Claude Code in Claude Code.

import { Badge, Button } from "@buff/ui/react"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { BuffSubscription } from "@opencode/schema/buff-subscription"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import type { Server } from "../../core/servers"
import { confirm } from "../../dialog/confirm"
import { useDialog } from "../../dialog/dialogs"
import { useI18n } from "../../i18n/provider"
import { useConnection } from "../../react/core"
import { SettingsList, SettingsSection, SwitchRow } from "../../settings/kit"
import { showToast } from "../../shell/notifications/toast"
import { useOpenSession } from "../page"
import { at, useRpcChanged } from "../settings/rpc"
import "../subscription/subscription.css"

const STATUS_MS = 5 * 60_000
const RUNNING_MS = 15_000

/** What Claude Code says about itself, read while the page is open. */
export function useClaudeCode(server: Server, directory: string | undefined, sessions = true) {
  const client = useQueryClient()
  const connected = useConnection(server).status === "connected"
  const rpc = server.api().rpc(BuffClaudeCode.Rpc)
  const key = ["buff-claude-code", server.key]
  const status = useQuery({
    queryKey: [...key, "status"],
    enabled: connected,
    retry: false,
    refetchInterval: STATUS_MS,
    queryFn: () => rpc.status({}, at(directory)),
  })
  const running = useQuery({
    queryKey: [...key, "running"],
    enabled: sessions && connected && status.data !== undefined && status.data.state !== "missing" && status.data.state !== "off",
    retry: false,
    refetchInterval: RUNNING_MS,
    queryFn: () => rpc.running({}, at(directory)).then((result) => result.sessions),
  })
  // Switched on or off here or in the console (#1203).
  useRpcChanged(
    connected,
    (signal) => rpc.events.subscribe("changed", { signal }),
    () => void client.invalidateQueries({ queryKey: key }),
  )
  return {
    rpc,
    status: status.data,
    running: running.data ?? [],
    /** Ask Claude Code again: the sign-in and the limits as they are now. */
    refresh: () =>
      rpc.status({ refresh: true }, at(directory)).then((next) => {
        client.setQueryData([...key, "status"], next)
        return client.invalidateQueries({ queryKey: [...key, "running"] })
      }),
    reread: () => client.invalidateQueries({ queryKey: [...key, "running"] }),
    /** What the last turn told about the limits and the sign-in, without asking Claude Code anew. */
    recheck: () => client.invalidateQueries({ queryKey: [...key, "status"] }),
  }
}

/** The plan's limit windows, drawn as the Buff subscription's are. */
export function ClaudeCodeWindows(props: { windows: readonly BuffClaudeCode.Window[] }) {
  const t = useI18n().buff.t
  const now = Date.now()
  return props.windows.map((window) => (
    <div key={window.id} className="flex flex-col gap-1" data-slot="window" data-window={window.id}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="ui-note">{BuffClaudeCode.windowLabel(window.id, t)}</span>
        <span className="ui-num font-medium">{BuffSubscription.usedLabel(window, t)}</span>
      </div>
      <div
        className="buff-usage-meter"
        role="progressbar"
        aria-label={BuffClaudeCode.windowLabel(window.id, t)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(window.usedPct, 100)}
        data-state={BuffSubscription.windowTone(window, {})}
      >
        <span style={{ width: `${Math.min(window.usedPct, 100)}%` }} />
      </div>
      <span className="ui-hint" data-slot="reset">
        {BuffSubscription.resetLabel(window, now, t) ?? t("not started yet")}
      </span>
    </div>
  ))
}

/** Whether Claude Code is signed in, by what and until when, and the limits of its plan. */
export function ClaudeCodeState(props: { status: BuffClaudeCode.Status }) {
  const i18n = useI18n()
  const t = i18n.buff.t
  const status = props.status
  const expires = status.expires ? new Date(status.expires) : undefined
  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={status.state === "signed-in" ? "ui-title" : "ui-note"} data-slot="state">
            {BuffClaudeCode.describe(status, t)}
          </span>
          {status.version && <Badge>{t("version {version}", { version: status.version })}</Badge>}
        </div>
        {status.state === "signed-in" && expires && !Number.isNaN(expires.getTime()) && (
          <span className="ui-hint" data-slot="expires">
            {t("Sign-in valid until {date}", {
              date: new Intl.DateTimeFormat(i18n.intl, { dateStyle: "medium" }).format(expires),
            })}
          </span>
        )}
        {BuffClaudeCode.expiresSoon(status, Date.now()) && (
          <span className="ui-error" role="alert" data-slot="expires-soon">
            {t(BuffClaudeCode.EXPIRES_SOON)}
          </span>
        )}
        {status.apiKey && (
          <span className="ui-hint" data-slot="api-key">
            {t(BuffClaudeCode.API_KEY)}
          </span>
        )}
      </div>
      {status.state === "signed-in" && <ClaudeCodeWindows windows={status.windows} />}
      <span className="ui-hint">
        {t(BuffClaudeCode.ABOUT)}
      </span>
    </>
  )
}

export function ClaudeCodeSection(props: { server: Server; directory: string | undefined }) {
  const i18n = useI18n()
  const t = i18n.buff.t
  const dialog = useDialog()
  const openSession = useOpenSession()
  const claude = useClaudeCode(props.server, props.directory)
  const [busy, setBusy] = useState<string>()
  const status = claude.status
  if (!status) return null
  const during = (id: string, work: () => Promise<unknown>) => {
    setBusy(id)
    void work().finally(() => setBusy(undefined))
  }

  const enable = (enabled: boolean) =>
    claude.rpc.enable({ enabled }, at(props.directory)).then(
      () => claude.recheck(),
      () => showToast({ title: t("Could not save.") }),
    )
  const resume = (session: BuffClaudeCode.Running) =>
    during(`continue:${session.pid}`, () =>
      claude.rpc.continue({ session: session.session }, at(props.directory)).then(
        (result) =>
          result.sessionID
            ? openSession(props.server, result.sessionID)
            : showToast({ title: t("The session could not be brought over.") }),
        () => showToast({ title: t("The session could not be brought over.") }),
      ),
    )
  const stop = async (session: BuffClaudeCode.Running) => {
    const sure = await confirm(dialog, {
      title: t("Stop this Claude Code session?"),
      text: t("The session in {directory} will be stopped. Its conversation stays with Claude Code.", {
        directory: session.directory,
      }),
      action: t("Stop"),
      cancel: t("Cancel"),
      danger: true,
    })
    if (!sure) return
    during(`stop:${session.pid}`, () =>
      claude.rpc.stop({ pid: session.pid }, at(props.directory)).then(
        (result) => {
          if (!result.stopped) showToast({ title: t("The session could not be stopped.") })
          return claude.reread()
        },
        () => showToast({ title: t("The session could not be stopped.") }),
      ),
    )
  }

  return (
    <div className="contents" data-component="claude-code-section" data-state={status.state}>
      <SettingsSection title="Claude Code">
        <div className="flex flex-col gap-3">
          {status.state !== "missing" && (
            <SettingsList>
              <SwitchRow
                action="claude-code-enabled"
                title={t(BuffClaudeCode.USE)}
                checked={status.state !== "off"}
                disabled={busy === "enable"}
                onChange={(enabled) => during("enable", () => enable(enabled))}
              />
            </SettingsList>
          )}
          <ClaudeCodeState status={status} />
          {status.state !== "off" && (
            <div className="flex gap-2">
              <Button
                data-action="claude-code-refresh"
                disabled={busy === "refresh"}
                onClick={() => during("refresh", () => claude.refresh().catch(() => undefined))}
              >
                {t("Refresh")}
              </Button>
            </div>
          )}
        </div>
      </SettingsSection>
      {status.state !== "missing" && status.state !== "off" && (
        <SettingsSection title={t("Claude Code sessions running outside Buff Code")}>
          <SettingsList variant="catalog">
            {claude.running.length === 0 && <div className="settings-empty-line">{t("None are running now.")}</div>}
            {claude.running.map((session) => (
              <div key={session.pid} className="settings-entity-row" data-claude-session={session.session}>
                <div className="settings-entity-lead">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="settings-entity-name truncate">
                        {session.name || BuffClaudeCode.folder(session.directory)}
                      </span>
                      <Badge>{t(session.busy ? "working" : "waiting")}</Badge>
                    </div>
                    <span className="settings-entity-description truncate">{session.directory}</span>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  data-action="claude-code-continue"
                  disabled={busy !== undefined}
                  onClick={() => resume(session)}
                >
                  {t("Continue in Buff Code")}
                </Button>
                <Button
                  variant="ghost"
                  data-action="claude-code-stop"
                  disabled={busy !== undefined}
                  onClick={() => void stop(session)}
                >
                  {t("Stop")}
                </Button>
              </div>
            ))}
          </SettingsList>
        </SettingsSection>
      )}
    </div>
  )
}

// Where the window meets the Claude Code and Codex offer (#1138): the window's start, a project's
// chat opening, the line above the composer.

import { HarnessProgress } from "@buff/ui/react"
import { useEffect } from "react"
import type { Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { useI18n } from "../../i18n/provider"
import { useConnection } from "../../react/core"
import { useStore } from "../../react/use-store"
import { harnessJob, harnessOf } from "./harness"

/** The server's offer keeper, following its events while connected. */
export function useHarness(server: Server) {
  const harness = harnessOf(server, useDialog())
  const t = useI18n().buff.t
  const connected = useConnection(server).status === "connected"
  useEffect(() => (connected ? harness.watch(t) : undefined), [connected, harness, t])
  return { harness, connected }
}

/** The machine's offer when the window starts. */
export function HarnessOnStart(props: { server: Server }) {
  const { harness, connected } = useHarness(props.server)
  useEffect(() => {
    if (connected) void harness.machine()
  }, [connected, harness])
  return null
}

/** A project's offer when its chat opens — after the machine's. */
export function useHarnessProjectOffer(server: Server, directory: string | undefined) {
  const { harness, connected } = useHarness(server)
  useEffect(() => {
    if (connected && directory) void harness.project(directory)
  }, [connected, directory, harness])
}

/** The chats coming over: one line above the composer, the work goes on. */
export function BuffHarnessProgress(props: { server: Server }) {
  const job = useStore(harnessJob(props.server), (value) => value)
  if (job?.state !== "running") return null
  return (
    <div data-component="buff-harness-progress">
      <HarnessProgress done={job.done} total={job.total} />
    </div>
  )
}

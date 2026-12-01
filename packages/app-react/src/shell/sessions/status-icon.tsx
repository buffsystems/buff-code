// The mark before a chat in Recents (#1031, like Claude Code): its state at a glance — running, waiting
// for the person, an error, an unread answer, stopped, done; a chat with no turn yet gets a hollow ring.

import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { Check, CircleAlert, CircleDashed, CircleStop, CircleX, LoaderCircle } from "lucide-react"
import type { ComponentType } from "react"
import { useI18n } from "../../i18n/provider"

type Mark = { icon: ComponentType<{ className?: string }>; tone: string }

const ICON: Record<BuffSessionMarks.StatusKind, Mark> = {
  running: { icon: LoaderCircle, tone: "animate-spin text-warning" },
  permission: { icon: CircleAlert, tone: "text-primary" },
  question: { icon: CircleAlert, tone: "text-primary" },
  failed: { icon: CircleX, tone: "text-destructive" },
  unread: { icon: CircleDot, tone: "text-primary" },
  stopped: { icon: CircleStop, tone: "text-muted-foreground" },
  done: { icon: Check, tone: "text-success" },
}

export function SessionStatusIcon(props: { status?: { kind: BuffSessionMarks.StatusKind; label: string } }) {
  const i18n = useI18n()
  const { icon: Icon, tone }: Mark = props.status
    ? ICON[props.status.kind]
    : { icon: CircleDashed, tone: "text-muted-foreground/60" }
  const label = props.status ? i18n.buff.t(props.status.label) : undefined
  return (
    <span
      data-component="buff-session-status"
      data-kind={props.status?.kind ?? "new"}
      title={label}
      // #1042: `relative` anchors the hidden word below to the mark — anchored to the sidebar, the
      // words of rows scrolled out of the list stood below the window and the whole window scrolled.
      className="relative inline-flex size-4 shrink-0 items-center justify-center"
    >
      <Icon className={`size-3.5 ${tone}`} />
      {label && <span className="sr-only">{label}</span>}
    </span>
  )
}

/** A filled dot: an answer is waiting to be read. */
function CircleDot(props: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={props.className}>
      <circle cx="8" cy="8" r="4" fill="currentColor" />
    </svg>
  )
}

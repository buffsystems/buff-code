// A session's goal above the prompt (#463), like ZCode: «Goal · iteration N · state: text», the
// reason of the last check and Task / Pause / Resume / Reset (Task — the whole goal, #1004). It is set with `/goal`. Ported from the
// Solid window's buff/goal/goal-bar.tsx; the session composer mounts it for its session.

import { Button, Dialog, DialogBody } from "@buff/ui/react"
import { BuffGoal } from "@opencode/schema/buff-goal"
import { ChevronDown, FlaskConical } from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { useConnection } from "../../react/core"
import { useStore } from "../../react/use-store"
import { showToast } from "../../shell/notifications/toast"
import { createGoalController } from "./controller"
import { Markdown } from "../../session/timeline/markdown/markdown"
import "../bar.css"

export function BuffGoalBar(props: { server: Server; directory: string; sessionID: string }) {
  const t = useI18n().buff.t
  const connected = useConnection(props.server).status === "connected"
  const controller = useMemo(() => {
    const rpc = props.server.api().rpc(BuffGoal.Rpc)
    const at = { location: { directory: props.directory } }
    return createGoalController({
      rpc: {
        get: (input) => rpc.get(input, at),
        pause: (input) => rpc.pause(input, at),
        resume: (input) => rpc.resume(input, at),
        clear: (input) => rpc.clear(input, at),
      },
      session: props.sessionID,
      subscribe: (handler) => rpc.events.on("changed", (event) => handler(event.data)),
      notify: (text) => showToast({ title: t("Goal"), description: t(text) }),
    })
  }, [props.server, props.directory, props.sessionID, t])
  useEffect(() => {
    if (!connected) return
    void controller.refresh()
    return controller.start()
  }, [controller, connected])
  const goal = useStore(controller.store, (value) => value)
  const [reading, setReading] = useState(false)
  if (!goal) return null
  const running = goal.status === "active" || goal.status === "checking"
  return (
    <div className="buff-bar buff-bar--stacked" data-component="buff-goal-bar" data-status={goal.status}>
      <div className="buff-bar__line">
        <FlaskConical aria-hidden className="buff-bar__icon" />
        <span className="buff-bar__text buff-goal__text">{BuffGoal.line(goal, t)}</span>
        {/* #1004: the goal's whole task, as the person set it. */}
        <Button size="sm" variant="ghost" data-action="buff-goal-task" onClick={() => setReading(true)}>
          {t("Task")}
        </Button>
        {running && (
          <Button size="sm" variant="ghost" data-action="buff-goal-pause" onClick={() => void controller.pause()}>
            {t("Pause")}
          </Button>
        )}
        {goal.status === "paused" && (
          <Button size="sm" variant="ghost" data-action="buff-goal-resume" onClick={() => void controller.resume()}>
            {t("Resume")}
          </Button>
        )}
        <Button size="sm" variant="ghost" data-action="buff-goal-clear" onClick={() => void controller.clear()}>
          {t("Reset")}
        </Button>
      </div>
      {goal.reason && <GoalReason key={goal.reason} text={t(goal.reason)} />}
      {reading && (
        <Dialog open onOpenChange={(open) => !open && setReading(false)} title={t("The goal's task")} size="lg" closeLabel={t("Close")}>
          <DialogBody>
            <Markdown text={goal.text} cacheKey={`goal:${props.sessionID}`} />
          </DialogBody>
        </Dialog>
      )}
    </div>
  )
}

/**
 * The last check's comment (#1020): two lines at first, a click shows it whole and folds it back.
 * The chevron shows only when lines are cut; a new comment (the bar keys it) starts folded again.
 */
function GoalReason(props: { text: string }) {
  const t = useI18n().buff.t
  const [open, setOpen] = useState(false)
  const [cut, setCut] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || open) return
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [open])
  return (
    <button
      type="button"
      className="buff-bar__toggle buff-goal__reason"
      data-action="buff-goal-reason"
      data-open={open}
      aria-expanded={open}
      aria-label={t(open ? "Collapse the comment" : "Expand the comment")}
      onClick={() => setOpen(!open)}
    >
      <span ref={ref} className="buff-bar__reason">
        {props.text}
      </span>
      {(open || cut) && <ChevronDown aria-hidden className="buff-bar__icon buff-bar__chevron" />}
    </button>
  )
}

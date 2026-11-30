// The model's rounds and the tool calls of a stretch of work as two badges (#1021).

import { Badge } from "@buff/ui/react"
import { useI18n } from "../../../i18n/provider"
import type { WorkCount } from "./work-count"

/** A stretch of work as two badges: the model's rounds and the tool calls (#1021). */
export function WorkBadges(props: { work: WorkCount }) {
  const i18n = useI18n()
  return (
    <span data-component="work-badges" className="tool-work-badges">
      <Badge size="sm">{i18n.plural("ui.messagePart.work.steps", props.work.steps)}</Badge>
      <Badge size="sm">{i18n.plural("ui.messagePart.work.calls", props.work.calls)}</Badge>
    </span>
  )
}

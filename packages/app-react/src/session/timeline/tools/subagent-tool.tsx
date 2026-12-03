// A helper's call in the window (#753, #1057): the card every client draws (@buff/ui HelperCard) —
// folded at first, its head opens the helper's result, «Подробнее» under it opens the helper's chat.

import { HelperCard } from "@buff/ui/react"
import { subagentResult } from "@buff/ui/chat-logic"
import { Bot } from "lucide-react"
import { useI18n } from "../../../i18n/provider"
import { useTimeline } from "../context"
import { PacedMarkdown } from "../markdown/markdown"
import { Shimmer } from "../parts/basic-tool"
import { taskAgent } from "./info"
import { useAgents, useHelperWork, useSessionRunning, useTaskSession } from "./session"
import type { ToolProps } from "./types"
import { WorkBadges } from "./work-badges"

export function SubagentTool(props: ToolProps) {
  const i18n = useI18n()
  const timeline = useTimeline()
  const agents = useAgents()
  const matched = useTaskSession(props.input)
  const metadataID =
    typeof props.metadata.sessionID === "string" && props.metadata.sessionID ? props.metadata.sessionID : undefined
  const childID = metadataID ?? matched
  const childRunning = useSessionRunning(childID)
  const agent = taskAgent(props.input.agent, agents)
  const background =
    props.metadata.background === true || (props.status === "completed" && props.metadata.status === "running")
  const description = typeof props.input.description === "string" ? props.input.description : ""
  const running = props.status === "streaming" || props.status === "running" || childRunning
  const work = useHelperWork(childID, running)
  const href = childID ? timeline.actions.sessionHref?.(childID) : undefined
  const navigate = timeline.actions.navigateToSession
  const output = props.output ? subagentResult(props.output).trim() : ""
  if (props.status === "streaming")
    return (
      <div data-component="task-tool-delegating" className="tool-task tool-task--delegating">
        <Bot aria-hidden className="tool-task__icon" />
        <Shimmer text={i18n.t("ui.tool.agent.delegating")} className="min-w-0 truncate" />
      </div>
    )
  const status = running ? "running" : props.status === "error" ? "error" : "done"
  const name = agent.name ?? i18n.t("ui.tool.agent.default")
  return (
    <HelperCard
      className="tool-helper"
      agent={background ? `${name} · ${i18n.buff.t("in the background")}` : name}
      title={description}
      status={status}
      statusLabel={i18n.buff.t(
        status === "running" ? "Helper is working" : status === "error" ? "Helper failed" : "Helper is done",
      )}
      {...(work && work.steps > 0 ? { meta: <WorkBadges work={work} /> } : {})}
      {...(childID && (href || navigate)
        ? {
            more: {
              label: i18n.buff.t("More details"),
              ...(href ? { href } : {}),
              ...(navigate ? { onOpen: () => navigate(childID) } : {}),
            },
          }
        : {})}
    >
      {output ? (
        <PacedMarkdown text={output} cacheKey={`helper:${childID ?? description}`} streaming={false} />
      ) : undefined}
    </HelperCard>
  )
}

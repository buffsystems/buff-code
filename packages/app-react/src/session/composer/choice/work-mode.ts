// The chat's work mode and permission mode (#450, #894, #1074) as the one composer takes them: how
// far the agent is trusted — ask before edits and commands, edit on its own, full access — and
// what it is doing — working, drafting a plan («Plan»: the plan agent) or setting itself up
// («Self-setup»: the setup agent). The modes offered are the agents the engine has; the words are
// the composer's. A session not created yet remembers the choice and is created with it.

import type { WorkMode } from "@buff/ui/chat-logic"
import type { PermissionMode } from "@buff/ui/chat-model"
import { BuffPermissionMode as Mode } from "@opencode/schema/buff-permission-mode"
import { BuffSetup } from "@opencode/schema/buff-setup"
import { formatServerError } from "@opencode/app/react-reuse/server-errors"
import { useEffect, useState } from "react"
import { planByDefault, preferMode, preferredMode } from "../../../buff/permission-preference"
import type { Server } from "../../../core/servers"
import { useI18n } from "../../../i18n/provider"
import { useServerData } from "../../../react/core"
import { useStore } from "../../../react/use-store"
import { showToast } from "../../../shell/notifications/toast"
import type { ModelSelectionHandle } from "../models/use-selection"
import { useLongChatSwitch } from "./long-chat"

const PLAN = "plan"

/** What the composer shows and changes: the work mode and the modes offered, the permission mode. */
export type WorkChoice = {
  work: WorkMode
  works: WorkMode[]
  onWork(next: WorkMode): void
  mode: PermissionMode
  onMode(next: PermissionMode): void
  /** One of the person's own agents: the work goes back to Work, out of Plan's rules. */
  pickAgent(name: string): void
}

/** The rules a new session is created with, by the remembered mode. */
export function newSessionPermissions(agent: string | undefined) {
  return Mode.rules(preferredMode.get(), agent === PLAN)
}

/** The agent a work mode runs: Plan and Self-setup their own; Work the first that is neither, else the main one. */
export function workAgent(next: WorkMode, agents: readonly { name: string }[]): string {
  if (next === "plan") return PLAN
  if (next === "setup") return BuffSetup.AGENT
  return agents.find((agent) => agent.name !== PLAN && agent.name !== BuffSetup.AGENT)?.name ?? "build"
}

/** The work mode of an agent, and the modes the engine's agents offer. */
export function workOf(agent: string | undefined, agents: readonly { name: string }[]) {
  const has = (name: string) => agents.some((item) => item.name === name)
  const work: WorkMode = agent === PLAN ? "plan" : agent === BuffSetup.AGENT ? "setup" : "work"
  const works: WorkMode[] = [
    "work",
    ...(has(PLAN) ? ["plan" as const] : []),
    ...(has(BuffSetup.AGENT) ? ["setup" as const] : []),
  ]
  return { work, works }
}

/** In a session: its rules; in a draft: the remembered mode, applied when the session is created. */
export function useWorkChoice(props: {
  selection: ModelSelectionHandle
  server: Server
  sessionID?: string
  /** #1145: «Start a new chat» from the long-chat warning. */
  newChat?: () => void
}): WorkChoice {
  const t = useI18n().buff.t
  const selection = props.selection.selection
  const plan = selection.agent?.name === PLAN
  const { work, works } = workOf(selection.agent?.name, selection.agents)
  const permissions = useServerData(props.server, (state) =>
    props.sessionID ? state.session.info[props.sessionID]?.permissions : undefined,
  )
  const exists = useServerData(props.server, (state) => !!props.sessionID && !!state.session.info[props.sessionID])
  const remembered = useStore(preferredMode, (mode) => mode)
  const guarded = useLongChatSwitch({ server: props.server, sessionID: props.sessionID, newChat: props.newChat })
  const mode = exists ? Mode.modeOf(permissions, plan) : remembered

  const apply = (next: Mode.Mode, planned: boolean) => {
    preferMode(next)
    if (!props.sessionID || !exists) return
    void props.server
      .api()
      .session.update({ sessionID: props.sessionID, permissions: Mode.rules(next, planned) })
      .catch((error: unknown) =>
        showToast({
          title: t("Permission mode"),
          description: formatServerError(error, undefined, t("Could not change the mode.")),
        }),
      )
  }
  // A new session starts in «Plan» if the onboarding chose so (#457).
  const hasPlan = works.includes("plan")
  const [started, setStarted] = useState(false)
  useEffect(() => {
    if (started || !hasPlan || exists) return
    setStarted(true)
    if (planByDefault() && !plan) props.selection.setAgent(PLAN)
  }, [started, hasPlan, exists, plan, props.selection])

  return {
    work,
    works,
    // The agent of the mode is picked, and the permission rules follow Plan in and out.
    // #1145: in a long chat the person is warned first — the switch reads the whole chat again.
    onWork: (next) => {
      if (next === work) return
      guarded(() => {
        props.selection.setAgent(workAgent(next, selection.agents))
        if (plan || next === "plan") apply(mode ?? remembered, next === "plan")
      })
    },
    pickAgent: (name) =>
      guarded(() => {
        props.selection.setAgent(name)
        if (plan) apply(mode ?? remembered, false)
      }),
    mode: mode ?? "custom",
    // Custom rules are not picked here: they are made in the rules themselves.
    onMode: (next) => {
      if (next !== "custom") apply(next, plan)
    },
  }
}

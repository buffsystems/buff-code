// What the window's chat runs with, as the one composer takes it (#1074): the models the person
// lists, the model in force and its thinking modes, the context window, the person's own agents,
// the work and permission modes, the project of a new chat. Everything comes from the server's
// catalogs (the selection); the words are the composer's (`composerView`), none are made here.

import type { ChatChoice, ChatProject } from "@buff/ui/chat-logic"
import type { CatalogModel, ModelKey } from "../../../providers/models/catalog"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { BuffSetup } from "@opencode/schema/buff-setup"
import { pickerModels } from "../models/model-picker"
import type { Selection } from "../models/selection"
import type { WorkChoice } from "./work-mode"

/** A model's id in the composer: its provider and its own id. */
export const modelChoiceID = (model: Pick<CatalogModel, "id"> & { provider: { id: string } }) =>
  `${model.provider.id}:${model.id}`

export type ChoiceInput = {
  selection: Selection
  /** The context cap in force (0: the model's window); absent — no control. */
  context?: number
  work?: WorkChoice
  project?: ChatProject
  /** What a listed model is, beside its name: its provider and, for Claude Code, how it runs (#1174). */
  hint(model: CatalogModel): string
  /** An agent in words: the person's own keep their name. */
  agentName(name: string): string
  on: {
    model(key: ModelKey): void
    variant(id: string | undefined): void
    context(id: string): void
    /** No paid provider: the chip asks to sign in. */
    signIn(): void
    /** Nothing listed: the chip opens the whole catalog. */
    choose(): void
    /** «Manage models»: which models the panel lists. */
    manage(): void
    /** «Session details», where the window has them; absent — no row. */
    details?(): void
  }
}

/** The plan and setup agents are the work modes, not agents to pick. */
const WORK_AGENTS = new Set(["plan", BuffSetup.AGENT])

export function chatChoice(input: ChoiceInput): ChatChoice {
  const selection = input.selection
  const model = selection.model
  const listed = selection.paid ? pickerModels(selection.listed) : []
  // Claude Code (#1174) runs the turn itself: with its own instructions and its own handling of a
  // long chat. Buff Code's agents, work modes and context cap do not reach it — they are not offered.
  const claude = model?.provider.id === BuffClaudeCode.PROVIDER
  const agents =
    selection.agentsVisible && !claude ? selection.agents.filter((agent) => !WORK_AGENTS.has(agent.name)) : []
  // A window nobody named (#898) is not the model's: the choices then know no maximum.
  const window = model && !model.limit.assumed ? model.limit.context : undefined
  return {
    ...(input.project ? { project: input.project } : {}),
    model: model ? { id: modelChoiceID(model), name: model.name } : {},
    modelDisabled: selection.loading,
    models: listed.map((item) => ({ id: modelChoiceID(item), name: item.name, hint: input.hint(item) })),
    onPickModel: (id) => {
      const item = listed.find((entry) => modelChoiceID(entry) === id)
      if (item) input.on.model({ providerID: item.provider.id, modelID: item.id })
    },
    onModel: selection.paid ? input.on.choose : input.on.signIn,
    ...(selection.paid ? { onManageModels: input.on.manage } : {}),
    ...(input.on.details ? { onDetails: input.on.details } : {}),
    ...(selection.variants.length
      ? {
          variant: selection.variant ?? "default",
          variants: selection.variants,
          onPickVariant: (id: string) => input.on.variant(id === "default" ? undefined : id),
        }
      : {}),
    ...(input.context !== undefined && model && !claude
      ? { context: { tokens: input.context, ...(window ? { window } : {}) }, onPickContext: input.on.context }
      : {}),
    ...(agents.length > 1
      ? {
          agents: agents.map((agent) => ({ id: agent.name, name: input.agentName(agent.name) })),
          ...(selection.agent && !WORK_AGENTS.has(selection.agent.name) ? { agent: selection.agent.name } : {}),
          ...(input.work ? { onPickAgent: input.work.pickAgent } : {}),
        }
      : {}),
    ...(input.work
      ? {
          work: input.work.work,
          works: claude ? [input.work.work] : input.work.works,
          onWork: input.work.onWork,
          mode: input.work.mode,
          onMode: input.work.onMode,
        }
      : {}),
  }
}

export * as WorkflowLazy from "./lazy.js"

import { BuffWorkflowTools } from "../workflow-tools.js"

/**
 * Ленивая загрузка инструментов сценариев (#1126): чат, где о сценариях речи не было, видит
 * один вход — `workflow_guide`; он открывает остальные. Чат, из которого идёт прогон, открыт
 * сразу: ему приходят итоги и вопросы актёров. Инструменты актёра видны только актёрам.
 */

const tools = BuffWorkflowTools.tools
const ACTOR: readonly string[] = [tools.result.name, tools.question.name]
const ENTRY = tools.guide.name
const LAZY = Object.values(tools)
  .map((tool) => tool.name)
  .filter((name) => name !== ENTRY && !ACTOR.includes(name))

export type Session = {
  /** Сессия актёра прогона. */
  readonly actor: boolean
  /** Руководство прочитано в этой сессии или из неё запущен прогон. */
  readonly opened: boolean
}

/** Инструменты сценариев, которых сессия не видит. */
export function hidden(session: Session): readonly string[] {
  if (session.actor) return []
  return session.opened ? ACTOR : [...LAZY, ...ACTOR]
}

/** Память о сессиях: актёры и те, из которых шли прогоны (прежние подгружаются один раз). */
export function make(past: () => Promise<readonly { readonly session?: string }[]>) {
  const actors = new Set<string>()
  const guided = new Set<string>()
  const roots = new Set<string>()
  let loaded: Promise<void> | undefined
  const load = () =>
    (loaded ??= past().then((runs) => {
      for (const run of runs) if (run.session) roots.add(run.session)
    }))
  return {
    guided,
    actor: (session: string) => void actors.add(session),
    root: (session: string | undefined) => void (session && roots.add(session)),
    hidden: async (session: string) => {
      if (actors.has(session)) return hidden({ actor: true, opened: false })
      if (!guided.has(session) && !roots.has(session)) await load()
      return hidden({ actor: false, opened: guided.has(session) || roots.has(session) })
    },
  }
}

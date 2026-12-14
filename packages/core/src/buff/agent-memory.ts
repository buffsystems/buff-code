export * as BuffAgentMemory from "./agent-memory.js"

import { createHash } from "node:crypto"
import path from "node:path"
import { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"
import { Template } from "../util/template.js"
import text from "./prompts/agent-memory.md" with { type: "text" }

/**
 * Своя память субагента (#1137). У агента с полем `memory` — отдельный каталог записей, свой на
 * каждого агента; память человека и проекта он в своих чатах не получает и не меняет.
 *   - `user`    — в настройках пользователя: `<настройки>/agent-memory/<агент>/` — во всех проектах;
 *   - `project` — в проекте, вместе с репозиторием: `<проект>/.buff/agent-memory/<агент>/`;
 *   - `local`   — в данных Buff у пользователя, для этого проекта, не в репозитории:
 *                 `<данные>/agent-memory/<проект>-<отпечаток>/<агент>/`.
 * Выключенная или приостановленная память выключает и эту; пределы оглавления — те же.
 */
export type Scope = "user" | "project" | "local"
export const SCOPES: readonly Scope[] = ["user", "project", "local"]
export const STORE = "agent-memory"

export interface Where {
  /** Каталог настроек пользователя. */
  readonly user: string
  /** Данные Buff у пользователя. */
  readonly data: string
  /** Корень проекта и его главный каталог (у рабочего дерева — основное дерево). */
  readonly project: string
  readonly canonical: string
}

const safe = (agent: string) => BuffMemoryEntry.slug(agent) || "agent"

export function dir(scope: Scope, agent: string, where: Where): string {
  if (scope === "user") return path.join(where.user, STORE, safe(agent))
  if (scope === "project") return path.join(where.project, ".buff", STORE, safe(agent))
  const mark = createHash("sha256").update(where.canonical).digest("hex").slice(0, 12)
  const name = BuffMemoryEntry.slug(path.basename(where.canonical)) || "project"
  return path.join(where.data, STORE, `${name}-${mark}`, safe(agent))
}

const sections = Template.sections(text)

/** Как память агента названа ему в ответах инструментов. */
export const NAME = Template.section(sections, "name")().trim()

/** Раздел системных инструкций агента о его памяти, с её оглавлением (`index` пуст — память пуста). */
export function rules(input: { readonly agent: string; readonly scope: Scope; readonly index: string }): string {
  return Template.section(
    sections,
    "rules",
  )({
    agent: input.agent,
    scope: Template.section(sections, `scope-${input.scope}`)().trim(),
    index: input.index.trim() || Template.section(sections, "empty")().trim(),
  }).trim()
}

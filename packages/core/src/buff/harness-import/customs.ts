// Buff (#1138): команды и агенты Claude Code и Codex — файлами команд и агентов Buff Code (#446).
// Команда Claude Code (`commands/<папка>/<имя>.md`) остаётся в своей папке: `/frontend:component`
// становится `/frontend/component`. Подстановки `$ARGUMENTS`, `$1`… и `` !`команда` `` у Buff Code
// те же. Агент Claude Code — субагентом: его инструменты — правилами разрешений Buff Code, память —
// полем `memory` (#1137). Чего у Buff Code нет, называется в заметках. Pure.
import type { BuffI18n } from "@opencode/schema/buff-i18n"
import { frontmatter, markdownFile, yamlValue } from "./markdown.js"

export interface Custom {
  kind: "command" | "agent"
  /** Имя в Buff Code: `deploy`, `git/sync`. */
  id: string
  /** Файл относительно каталога настроек: `commands/git/sync.md`. */
  file: string
  content: string
  notes: string[]
}
export type Converted = { ok: true; custom: Custom } | { ok: false; reason: string }

const PART = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
/** Имя записи, какое принимает Buff Code: строчная латиница, цифры, дефис; у команды — с папками. */
export const customID = (value: string): string =>
  value.replaceAll("\\", "/").replace(/\.md$/i, "").split("/").map(PART).filter(Boolean).join("/")

const text = (value: unknown) => (typeof value === "string" ? value.trim() : undefined)
const dropped = (fields: string[], t: BuffI18n.T) =>
  fields.length ? [t("not carried over: {fields}", { fields: fields.join(", ") })] : []
/** Модель по имени провайдера и модели — её Buff Code поймёт; псевдоним другого клиента — нет. */
const modelOf = (value: unknown) => {
  const model = text(value)
  return model && /^[^/#\s]+\/[^#\s]+$/.test(model) ? model : undefined
}

/** Команда Claude Code: `relative` — путь файла под `commands/`. */
export function claudeCommand(relative: string, content: string, t: BuffI18n.T): Converted {
  const parsed = frontmatter(content, t)
  if (!parsed.ok) return parsed
  const id = customID(relative)
  if (!id) return { ok: false, reason: t("the command has no name") }
  const known = new Set(["description", "model"])
  const model = modelOf(parsed.data.model)
  const lost = Object.keys(parsed.data).filter((key) => !known.has(key) || (key === "model" && !model))
  return {
    ok: true,
    custom: {
      kind: "command",
      id,
      file: `commands/${id}.md`,
      content: markdownFile(
        [
          ["description", text(parsed.data.description)],
          ["model", model],
        ],
        parsed.body,
      ),
      notes: dropped(lost, t),
    },
  }
}

/**
 * Промпт Codex (`~/.codex/prompts/<имя>.md`): `$1`–`$9` и `$ARGUMENTS` — как у Buff Code, `$$` —
 * знак доллара. Именованных подстановок (`$FILE` из `FILE=…`) у Buff Code нет — названо в заметке.
 */
export function codexPrompt(relative: string, content: string, t: BuffI18n.T): Converted {
  const parsed = frontmatter(content, t)
  if (!parsed.ok) return parsed
  const id = customID(relative)
  if (!id) return { ok: false, reason: t("the command has no name") }
  const lost = Object.keys(parsed.data).filter((key) => key !== "description")
  const named = [...new Set(parsed.body.match(/(?<!\$)\$(?!ARGUMENTS\b)[A-Z][A-Z0-9_]*/g) ?? [])]
  const notes = [
    ...dropped(lost, t),
    ...(named.length ? [t("named placeholders are not filled in: {names}", { names: named.join(", ") })] : []),
  ]
  return {
    ok: true,
    custom: {
      kind: "command",
      id,
      file: `commands/${id}.md`,
      content: markdownFile([["description", text(parsed.data.description)]], parsed.body.replaceAll("$$", "$")),
      notes,
    },
  }
}

/** Инструменты Claude Code — действия разрешений Buff Code. */
const TOOLS: Record<string, string> = {
  Read: "read",
  Write: "edit",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Bash: "shell",
  Glob: "glob",
  Grep: "grep",
  WebFetch: "webfetch",
  WebSearch: "websearch",
  Task: "subagent",
  Agent: "subagent",
  Skill: "skill",
  AskUserQuestion: "question",
}

const COLORS: Record<string, string> = {
  red: "#ef4444",
  orange: "#f97316",
  yellow: "#eab308",
  green: "#22c55e",
  cyan: "#06b6d4",
  blue: "#3b82f6",
  purple: "#a855f7",
  pink: "#ec4899",
}

const toolList = (value: unknown): string[] =>
  (Array.isArray(value) ? value.map(String) : typeof value === "string" ? value.split(",") : [])
    .map((item) => item.trim().replace(/\(.*\)$/, ""))
    .filter(Boolean)

interface Rule {
  action: string
  effect: "allow" | "deny"
}

/** Список инструментов — «всё запрещено, кроме этих»; запрещённые — запретом. Неизвестные названы. */
function rulesOf(tools: string[] | undefined, denied: string[], unknown: string[]): Rule[] {
  const map = (names: string[]) =>
    names.flatMap((name) => {
      const action = TOOLS[name]
      if (!action) unknown.push(name)
      return action ? [action] : []
    })
  const allowed = tools ? [...new Set(map(tools))] : []
  const deny = [...new Set(map(denied))]
  return [
    ...(tools
      ? [{ action: "*", effect: "deny" as const }, ...allowed.map((action) => ({ action, effect: "allow" as const }))]
      : []),
    ...deny.map((action) => ({ action, effect: "deny" as const })),
  ]
}

function agentFile(input: {
  description: string
  model?: string
  color?: string
  steps?: number
  memory?: string
  rules: Rule[]
  body: string
}): string {
  const head = [
    `description: ${yamlValue(input.description)}`,
    "mode: subagent",
    ...(input.model ? [`model: ${yamlValue(input.model)}`] : []),
    ...(input.color ? [`color: ${yamlValue(input.color)}`] : []),
    ...(input.steps ? [`steps: ${input.steps}`] : []),
    ...(input.memory ? [`memory: ${input.memory}`] : []),
    ...(input.rules.length
      ? [
          "permissions:",
          ...input.rules.flatMap((rule) => [
            `  - action: ${yamlValue(rule.action)}`,
            `    resource: "*"`,
            `    effect: ${rule.effect}`,
          ]),
        ]
      : []),
  ]
  return `---\n${head.join("\n")}\n---\n\n${input.body.trim()}\n`
}

/** Агент Claude Code (`agents/<имя>.md`): имя и описание обязательны, текст — его инструкция. */
export function claudeAgent(relative: string, content: string, t: BuffI18n.T): Converted {
  const parsed = frontmatter(content, t)
  if (!parsed.ok) return parsed
  const data = parsed.data
  const id = customID(text(data.name) || relative.split(/[\\/]/).pop()!)
  const description = text(data.description)
  if (!id || id.includes("/")) return { ok: false, reason: t("the agent has no name") }
  if (!description) return { ok: false, reason: t("the agent has no description") }
  if (!parsed.body.trim()) return { ok: false, reason: t("the agent has no instructions") }
  const unknown: string[] = []
  const rules = rulesOf(
    data.tools === undefined ? undefined : toolList(data.tools),
    toolList(data.disallowedTools),
    unknown,
  )
  const model = modelOf(data.model)
  const color =
    COLORS[text(data.color)?.toLowerCase() ?? ""] ??
    (/^#[0-9a-f]{6}$/i.test(text(data.color) ?? "") ? text(data.color) : undefined)
  const steps =
    typeof data.maxTurns === "number" && Number.isInteger(data.maxTurns) && data.maxTurns > 0
      ? data.maxTurns
      : undefined
  const memory = ["user", "project", "local"].includes(text(data.memory) ?? "") ? text(data.memory) : undefined
  const used = new Set([
    "name",
    "description",
    "tools",
    "disallowedTools",
    ...(model ? ["model"] : []),
    ...(color ? ["color"] : []),
    ...(steps ? ["maxTurns"] : []),
    ...(memory ? ["memory"] : []),
  ])
  const lost = Object.keys(data).filter((key) => !used.has(key))
  return {
    ok: true,
    custom: {
      kind: "agent",
      id,
      file: `agents/${id}.md`,
      content: agentFile({ description, model, color, steps, memory, rules, body: parsed.body }),
      notes: [
        ...dropped(lost, t),
        ...(unknown.length
          ? [t("tools Buff Code does not have: {tools}", { tools: [...new Set(unknown)].join(", ") })]
          : []),
      ],
    },
  }
}

/** Агент Codex (`agents/<имя>.toml`, уже разобранный): `developer_instructions` — его инструкция. */
export function codexAgent(relative: string, data: Record<string, unknown>, t: BuffI18n.T): Converted {
  const id = customID(
    text(data.name) ||
      relative
        .split(/[\\/]/)
        .pop()!
        .replace(/\.toml$/i, ""),
  )
  const body = text(data.developer_instructions)
  if (!id || id.includes("/")) return { ok: false, reason: t("the agent has no name") }
  if (!body) return { ok: false, reason: t("the agent has no instructions") }
  const model = modelOf(data.model)
  const used = new Set(["name", "description", "developer_instructions", ...(model ? ["model"] : [])])
  return {
    ok: true,
    custom: {
      kind: "agent",
      id,
      file: `agents/${id}.md`,
      content: agentFile({ description: text(data.description) || id, model, rules: [], body }),
      notes: dropped(
        Object.keys(data).filter((key) => !used.has(key)),
        t,
      ),
    },
  }
}

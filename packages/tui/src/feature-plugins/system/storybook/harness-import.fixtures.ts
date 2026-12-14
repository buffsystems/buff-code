// Fixtures (#1138): what a busy machine and one of its projects hold in Claude Code and Codex.
// The engine words details and reasons in the console's language, so they come in both.
import type { HarnessItem, HarnessOffer, HarnessResultGroup } from "../../../component/dialog-harness-import"
import { currentLocale } from "../../buff/locale-state"

const w = (ru: string, en: string) => (currentLocale() === "en" ? en : ru)
const claude = (name: string, detail?: string, more: Partial<HarnessItem> = {}): HarnessItem => ({
  name,
  source: "claude",
  detail,
  ...more,
})
const codex = (name: string, detail?: string, more: Partial<HarnessItem> = {}): HarnessItem => ({
  name,
  source: "codex",
  detail,
  ...more,
})
const broken = () => w("ошибка в заголовке YAML, строка 3", "broken YAML header, line 3")

/** One project's chats listed one by one: title and the date it was last written in. */
function notificationChats(): HarnessItem[] {
  const chat = (ru: string, en: string, ruDate: string, enDate: string) => claude(w(ru, en), w(ruDate, enDate))
  return [
    chat("Очередь писем на Redis", "A mail queue on Redis", "12 ноября", "12 November"),
    chat("Шаблоны пуш-уведомлений", "Push notification templates", "9 ноября", "9 November"),
    chat("Почему письма уходят дважды", "Why mail goes out twice", "2 ноября", "2 November"),
    chat("Отписка в один клик", "One-click unsubscribe", "28 октября", "28 October"),
    chat("Тесты для вебхуков", "Tests for the webhooks", "21 октября", "21 October"),
    chat("Лимиты отправки SMS", "SMS sending limits", "3 октября", "3 October"),
  ]
}

/**
 * Partly picked (the owner's «точечно»): everything that can be, but one MCP server, one project's
 * chats and two chats of another.
 */
export function partialPick(offer: HarnessOffer): string[] {
  const notifications = offer.groups.find((g) => g.kind === "chats")?.items.find((i) => i.name === "notifications")
  const skip = [
    "mcp/claude:postgres",
    "chats/claude:billing-service",
    ...(notifications?.children ?? []).slice(2, 4).map((c) => `chats/claude:notifications/claude:${c.name}`),
  ]
  const leaves = (parent: string, items: readonly HarnessItem[]): string[] =>
    items.flatMap((item) =>
      item.children
        ? leaves(`${parent}/${item.source}:${item.name}`, item.children)
        : item.state
          ? []
          : [`${parent}/${item.source}:${item.name}`],
    )
  return offer.groups
    .filter((group) => group.kind !== "works")
    .flatMap((group) => leaves(group.kind, group.items))
    .filter((key) => skip.every((out) => key !== out && !key.startsWith(`${out}/`)))
}

export function machineOffer(): HarnessOffer {
  const cmd = w("команда", "command")
  const agent = w("агент", "agent")
  return {
    scope: "machine",
    groups: [
      {
        kind: "mcp",
        items: [
          claude("github", "~/.claude.json"),
          claude("postgres", "~/.claude.json"),
          claude("playwright", "~/.claude.json", { state: "exists" }),
          claude("linear", "~/.claude.json"),
          codex("sentry", "~/.codex/config.toml"),
          codex("context7", "~/.codex/config.toml"),
        ],
      },
      {
        kind: "commands",
        items: [
          claude("/review-pr", cmd),
          claude("/fix-issue", cmd),
          claude("/release-notes", cmd),
          claude("/deploy-check", cmd),
          claude("/explain", cmd),
          claude("/write-tests", cmd),
          codex("/changelog", cmd),
          codex("/refactor", cmd),
          claude("/standup", cmd, { state: "unreadable", reason: broken() }),
          claude("code-reviewer", agent),
          claude("test-runner", agent),
          codex("docs-writer", agent),
        ],
      },
      { kind: "instructions", items: [codex("~/.codex/AGENTS.md")] },
      { kind: "memory", items: [codex("~/.codex/memories", w("заметок: 23", "notes: 23"))] },
      {
        kind: "claudeMemory",
        items: [
          claude("shop-api", w("заметок: 18", "notes: 18")),
          claude("billing-service", w("заметок: 9", "notes: 9")),
          claude("infra", w("заметок: 4", "notes: 4")),
          claude("code-reviewer", w("память агента", "agent memory")),
          claude("test-runner", w("память агента", "agent memory")),
        ],
      },
      {
        kind: "projects",
        items: [
          claude("~/work/shop-api"),
          claude("~/work/billing-service"),
          codex("~/work/mobile-app"),
          claude("~/work/infra"),
          codex("~/work/data-pipeline"),
          claude("~/work/site", undefined, { state: "exists" }),
          codex("~/work/ml-experiments"),
          claude("~/work/admin-panel"),
          claude("~/work/notifications"),
          codex("~/work/search-indexer"),
          claude("~/oss/markdown-lint"),
          codex("~/oss/tiny-http"),
          claude("~/notes", undefined, { state: "exists" }),
          claude("~/tmp/spike-websockets"),
        ],
      },
      {
        kind: "chats",
        items: [
          claude("shop-api", undefined, { count: 96 }),
          claude("billing-service", undefined, { count: 71 }),
          codex("mobile-app", undefined, { count: 54 }),
          claude("infra", undefined, { count: 48 }),
          codex("data-pipeline", undefined, { count: 41 }),
          claude("site", undefined, { count: 37 }),
          codex("ml-experiments", undefined, { count: 33 }),
          claude("notifications", undefined, { children: notificationChats() }),
          claude(w("Вне проектов", "Outside projects"), undefined, { count: 26 }),
        ],
      },
      {
        kind: "works",
        items: [claude("~/.claude/CLAUDE.md"), claude("~/.claude/skills", w("навыков: 5", "skills: 5"))],
      },
    ],
  }
}

export function projectOffer(): HarnessOffer {
  const cmd = w("команда", "command")
  return {
    scope: "project",
    project: "shop-api",
    groups: [
      {
        kind: "mcp",
        items: [
          claude("postgres", ".mcp.json"),
          claude("stripe", ".mcp.json"),
          claude("github", ".mcp.json", { state: "exists" }),
        ],
      },
      {
        kind: "commands",
        items: [
          claude("/migrate", cmd),
          claude("/seed-db", cmd),
          claude("api-reviewer", w("агент", "agent")),
          codex("/bench", cmd),
        ],
      },
      {
        kind: "claudeFiles",
        items: [
          claude("scripts", ".claude/scripts", {
            children: [
              claude("check.sh"),
              claude("shared.sh", undefined, {
                state: "excluded",
                reason: w("ссылка ведёт за пределы проекта", "the link points outside the project"),
              }),
            ],
          }),
          claude("settings.json", ".claude/settings.json", {
            state: "excluded",
            reason: w("хуки, разрешения и модель у Buff Code свои", "hooks, permissions and model are Buff Code’s own"),
          }),
          claude("workflows", ".claude/workflows", {
            children: [claude("deploy.md"), claude("release/notes.md")],
          }),
        ],
      },
      {
        kind: "claudeInstructions",
        items: [
          claude("CLAUDE.md", ".buff/AGENTS.md"),
          claude("services/billing/CLAUDE.md", "services/billing/.buff/AGENTS.md"),
        ],
      },
      {
        kind: "memory",
        items: [
          claude("MEMORY.md", w("автопамять, заметок: 18", "auto memory, notes: 18"), { state: "exists" }),
          claude("api-reviewer", w("память агента", "agent memory"), { state: "exists" }),
        ],
      },
      { kind: "personalMcp", items: [claude("sentry", "~/.claude.json"), claude("grafana", "~/.claude.json")] },
      {
        kind: "works",
        items: [
          codex("AGENTS.md"),
          claude("services/web/CLAUDE.md", undefined, {
            detail: w("читается, когда работа доходит до этой папки", "read when work reaches this folder"),
          }),
          claude(".claude/rules", w("файлов: 3", "files: 3")),
          claude(".claude/skills", w("навыков: 2", "skills: 2")),
        ],
      },
    ],
  }
}

export function machineResult(): HarnessResultGroup[] {
  return [
    { kind: "mcp", moved: 5, already: 1, skipped: [] },
    { kind: "commands", moved: 11, already: 0, skipped: [{ name: "/standup", reason: broken() }] },
    { kind: "instructions", moved: 1, already: 0, skipped: [] },
    { kind: "memory", moved: 1, already: 0, skipped: [] },
    { kind: "claudeMemory", moved: 5, already: 0, skipped: [] },
    { kind: "projects", moved: 12, already: 2, skipped: [] },
    {
      kind: "chats",
      moved: 410,
      already: 0,
      skipped: [
        {
          name: w("shop-api · чат от 3 марта", "shop-api · chat of 3 March"),
          reason: w("файл чата обрывается на середине", "the chat file breaks off midway"),
        },
        {
          name: w("mobile-app · чат от 19 августа", "mobile-app · chat of 19 August"),
          reason: w("файл чата пуст", "the chat file is empty"),
        },
      ],
    },
  ]
}

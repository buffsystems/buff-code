// Buff (#1138): MCP-сервер Claude Code или Codex — записью сервера Buff Code (`schema/src/mcp.ts`).
// Переменные окружения переносятся ссылками `{env:VAR}` — значения не подставляются никогда. Чего у
// Buff Code нет, называется в заметках; сервер, который без этого не заработает, не переносится —
// с причиной. Pure.
import type { BuffI18n } from "@opencode/schema/buff-i18n"

type Raw = Record<string, unknown>
type Strings = Record<string, string>

export interface Timeout {
  startup?: number
  execution?: number
}
export interface Local {
  type: "local"
  command: string[]
  cwd?: string
  environment?: Strings
  disabled?: true
  timeout?: Timeout
}
export interface OAuth {
  client_id?: string
  client_secret?: string
  scope?: string
  callback_port?: number
  auth_server_metadata_url?: string
}
export interface Remote {
  type: "remote"
  url: string
  headers?: Strings
  oauth?: OAuth
  disabled?: true
  timeout?: Timeout
}
export type Server = Local | Remote

export type Converted = { ok: true; config: Server; notes: string[] } | { ok: false; reason: string }

const record = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value)
const text = (value: unknown) =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined
const port = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535 ? value : undefined
const msOf = (seconds: unknown) =>
  typeof seconds === "number" && seconds > 0 ? Math.max(1, Math.round(seconds * 1000)) : undefined

/**
 * `${VAR}` — ссылкой на переменную Buff Code `{env:VAR}`. У `${VAR:-по умолчанию}` значения по
 * умолчанию в Buff Code нет: пишется само значение по умолчанию, и это названо в заметке.
 */
export function envRefs(value: string, notes: string[], t: BuffI18n.T): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name: string, fallback?: string) => {
    if (fallback === undefined) return `{env:${name}}`
    notes.push(
      t(
        "the variable {name} has a default value: it is written as is — Buff Code has no default values for variables",
        {
          name,
        },
      ),
    )
    return fallback
  })
}

function stringsOf(value: unknown, change: (item: string) => string): Strings | undefined {
  if (!record(value)) return undefined
  const kept = Object.entries(value).flatMap(([key, item]) => {
    const got = text(item)
    return got === undefined ? [] : [[key, change(got)] as const]
  })
  return kept.length ? Object.fromEntries(kept) : undefined
}

const withTimeout = (timeout: Timeout) => (timeout.startup || timeout.execution ? { timeout } : {})

/** Сервер из `mcpServers` Claude Code: `~/.claude.json`, `.mcp.json`, личный сервер проекта. */
export function fromClaude(raw: unknown, t: BuffI18n.T): Converted {
  if (!record(raw)) return { ok: false, reason: t("the server entry is not an object") }
  const notes: string[] = []
  const refs = (value: string) => envRefs(value, notes, t)
  const type = text(raw.type) ?? "stdio"
  if (type === "stdio") {
    const command = text(raw.command)
    if (!command?.trim()) return { ok: false, reason: t("the server has no command") }
    const args = Array.isArray(raw.args) ? raw.args.flatMap((arg) => (text(arg) === undefined ? [] : [text(arg)!])) : []
    const environment = stringsOf(raw.env, refs)
    return {
      ok: true,
      config: { type: "local", command: [command, ...args].map(refs), ...(environment ? { environment } : {}) },
      notes,
    }
  }
  if (!["http", "streamable-http", "sse", "ws"].includes(type))
    return { ok: false, reason: t("unknown server type «{type}»", { type }) }
  const url = text(raw.url)
  if (!url?.trim()) return { ok: false, reason: t("the server has no address") }
  if (text(raw.headersHelper))
    return {
      ok: false,
      reason: t("it takes its headers from a command (headersHelper) — Buff Code cannot do that"),
    }
  if (type === "sse" || type === "ws")
    notes.push(
      t("transport {type} — Buff Code connects over Streamable HTTP; the server may not answer", {
        type: type.toUpperCase(),
      }),
    )
  const headers = stringsOf(raw.headers, refs)
  const oauth = record(raw.oauth) ? claudeOAuth(raw.oauth) : undefined
  return {
    ok: true,
    config: { type: "remote", url: refs(url), ...(headers ? { headers } : {}), ...(oauth ? { oauth } : {}) },
    notes,
  }
}

function claudeOAuth(raw: Raw): OAuth | undefined {
  const oauth: OAuth = {
    ...(text(raw.clientId) ? { client_id: text(raw.clientId) } : {}),
    ...(port(raw.callbackPort) ? { callback_port: port(raw.callbackPort) } : {}),
    ...(text(raw.authServerMetadataUrl) ? { auth_server_metadata_url: text(raw.authServerMetadataUrl) } : {}),
    ...(text(raw.scopes) ? { scope: text(raw.scopes) } : {}),
  }
  return Object.keys(oauth).length ? oauth : undefined
}

/** Сервер из `[mcp_servers.<имя>]` Codex: `~/.codex/config.toml`, `.codex/config.toml`. */
export function fromCodex(raw: unknown, t: BuffI18n.T): Converted {
  if (!record(raw)) return { ok: false, reason: t("the server entry is not a table") }
  const notes: string[] = []
  const disabled = raw.enabled === false ? { disabled: true as const } : {}
  const timeout = withTimeout({
    ...(msOf(raw.startup_timeout_sec) ? { startup: msOf(raw.startup_timeout_sec) } : {}),
    ...(msOf(raw.tool_timeout_sec) ? { execution: msOf(raw.tool_timeout_sec) } : {}),
  })
  if (Array.isArray(raw.enabled_tools) || Array.isArray(raw.disabled_tools))
    notes.push(t("the list of allowed and forbidden tools is not carried over"))
  const command = text(raw.command)
  if (command?.trim()) {
    const args = Array.isArray(raw.args) ? raw.args.flatMap((arg) => (text(arg) === undefined ? [] : [text(arg)!])) : []
    const forwarded = Array.isArray(raw.env_vars)
      ? raw.env_vars.flatMap((item) => {
          const name = text(item) ?? (record(item) ? text(item.name) : undefined)
          return name ? [[name, `{env:${name}}`] as const] : []
        })
      : []
    const environment = { ...stringsOf(raw.env, (value) => value), ...Object.fromEntries(forwarded) }
    const cwd = text(raw.cwd)
    return {
      ok: true,
      config: {
        type: "local",
        command: [command, ...args],
        ...(cwd ? { cwd } : {}),
        ...(Object.keys(environment).length ? { environment } : {}),
        ...disabled,
        ...timeout,
      },
      notes,
    }
  }
  const url = text(raw.url)
  if (!url?.trim()) return { ok: false, reason: t("the server has neither a command nor an address") }
  const bearer = text(raw.bearer_token_env_var)
  const headers: Strings = {
    ...stringsOf(raw.http_headers, (value) => value),
    ...stringsOf(raw.env_http_headers, (name) => `{env:${name}}`),
    ...(bearer ? { Authorization: `Bearer {env:${bearer}}` } : {}),
  }
  const oauth = record(raw.oauth) ? codexOAuth(raw.oauth) : undefined
  return {
    ok: true,
    config: {
      type: "remote",
      url,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(oauth ? { oauth } : {}),
      ...disabled,
      ...timeout,
    },
    notes,
  }
}

function codexOAuth(raw: Raw): OAuth | undefined {
  const oauth: OAuth = {
    ...(text(raw.client_id) ? { client_id: text(raw.client_id) } : {}),
    ...(text(raw.client_secret) ? { client_secret: text(raw.client_secret) } : {}),
    ...(port(raw.callback_port) ? { callback_port: port(raw.callback_port) } : {}),
    ...(text(raw.scope) ? { scope: text(raw.scope) } : {}),
  }
  return Object.keys(oauth).length ? oauth : undefined
}

/** Имя сервера, какое принимает Buff Code: латиница, цифры, дефис и подчёркивание. */
export const serverName = (name: string): string =>
  name
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "server"

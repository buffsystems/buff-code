import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { ServerConfig } from "@opencode/schema/mcp"
import { envRefs, fromClaude, fromCodex, serverName } from "../../../src/buff/harness-import/mcp"

const t = BuffI18n.english
const valid = Schema.decodeUnknownSync(ServerConfig)
const ok = (converted: ReturnType<typeof fromClaude>) => {
  if (!converted.ok) throw new Error(converted.reason)
  valid(converted.config)
  return converted
}

describe("переменные окружения (#1138)", () => {
  test("${VAR} — ссылкой {env:VAR}, значение не подставляется", () => {
    const notes: string[] = []
    expect(envRefs("Bearer ${TOKEN} and ${OTHER_1}", notes, t)).toBe("Bearer {env:TOKEN} and {env:OTHER_1}")
    expect(notes).toEqual([])
  })
  test("${VAR:-default} — значение по умолчанию как есть, с заметкой", () => {
    const notes: string[] = []
    expect(envRefs("${DB_URL:-postgres://localhost/dev}", notes, t)).toBe("postgres://localhost/dev")
    expect(notes).toEqual([
      "the variable DB_URL has a default value: it is written as is — Buff Code has no default values for variables",
    ])
  })
  test("$VAR без скобок и чужие фигурные скобки — как были", () => {
    expect(envRefs("$HOME {x} ${", [], t)).toBe("$HOME {x} ${")
  })
})

describe("MCP Claude Code → Buff Code (#1138)", () => {
  test("stdio: команда с аргументами, env — environment со ссылками", () => {
    expect(
      ok(
        fromClaude(
          { command: "npx", args: ["-y", "srv", "${ROOT}"], env: { TOKEN: "${GITHUB_TOKEN}", MODE: "fast" } },
          t,
        ),
      ),
    ).toEqual({
      ok: true,
      config: {
        type: "local",
        command: ["npx", "-y", "srv", "{env:ROOT}"],
        environment: { TOKEN: "{env:GITHUB_TOKEN}", MODE: "fast" },
      },
      notes: [],
    })
  })
  test("type stdio явно — то же", () => {
    expect(ok(fromClaude({ type: "stdio", command: "uvx" }, t)).config).toEqual({ type: "local", command: ["uvx"] })
  })
  test("http и streamable-http: адрес, заголовки со ссылками, OAuth", () => {
    for (const type of ["http", "streamable-http"])
      expect(
        ok(
          fromClaude(
            {
              type,
              url: "https://mcp.linear.app/mcp",
              headers: { Authorization: "Bearer ${LINEAR_KEY}" },
              oauth: {
                clientId: "cli",
                callbackPort: 8765,
                authServerMetadataUrl: "https://linear.app/.well-known/oauth-authorization-server",
                scopes: "read write",
              },
            },
            t,
          ),
        ),
      ).toEqual({
        ok: true,
        config: {
          type: "remote",
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: "Bearer {env:LINEAR_KEY}" },
          oauth: {
            client_id: "cli",
            callback_port: 8765,
            auth_server_metadata_url: "https://linear.app/.well-known/oauth-authorization-server",
            scope: "read write",
          },
        },
        notes: [],
      })
  })
  test("sse и ws: переносится адресом, транспорт назван в заметке", () => {
    const sse = ok(fromClaude({ type: "sse", url: "https://x/sse" }, t))
    expect(sse.config).toEqual({ type: "remote", url: "https://x/sse" })
    expect(sse.notes).toEqual(["transport SSE — Buff Code connects over Streamable HTTP; the server may not answer"])
    const ws = ok(fromClaude({ type: "ws", url: "wss://x/mcp" }, t))
    expect(ws.notes[0]).toContain("WS")
  })
  test("headersHelper — не переносится, с причиной", () => {
    expect(fromClaude({ type: "http", url: "https://v", headersHelper: "/bin/h" }, t)).toEqual({
      ok: false,
      reason: "it takes its headers from a command (headersHelper) — Buff Code cannot do that",
    })
  })
  test("без команды, без адреса, неизвестный тип, не объект — причина", () => {
    expect(fromClaude({ args: [] }, t)).toEqual({ ok: false, reason: "the server has no command" })
    expect(fromClaude({ type: "http" }, t)).toEqual({ ok: false, reason: "the server has no address" })
    expect(fromClaude({ type: "grpc", url: "grpc://x" }, t)).toEqual({
      ok: false,
      reason: "unknown server type «grpc»",
    })
    expect(fromClaude("x", t)).toEqual({ ok: false, reason: "the server entry is not an object" })
  })
  test("timeout и alwaysLoad Claude Code — не мешают", () => {
    expect(ok(fromClaude({ command: "a", timeout: 5000, alwaysLoad: true }, t)).config).toEqual({
      type: "local",
      command: ["a"],
    })
  })
})

describe("MCP Codex → Buff Code (#1138)", () => {
  test("stdio: env как есть, env_vars — ссылками, cwd, выключен, тайм-ауты в мс, фильтр инструментов — заметкой", () => {
    expect(
      ok(
        fromCodex(
          {
            command: "npx",
            args: ["-y", "ctx"],
            env: { MODE: "fast" },
            env_vars: ["CTX_KEY", { name: "CTX_REGION" }],
            cwd: "/opt/ctx",
            enabled: false,
            startup_timeout_sec: 20,
            tool_timeout_sec: 90.5,
            enabled_tools: ["resolve"],
          },
          t,
        ),
      ),
    ).toEqual({
      ok: true,
      config: {
        type: "local",
        command: ["npx", "-y", "ctx"],
        cwd: "/opt/ctx",
        environment: { MODE: "fast", CTX_KEY: "{env:CTX_KEY}", CTX_REGION: "{env:CTX_REGION}" },
        disabled: true,
        timeout: { startup: 20000, execution: 90500 },
      },
      notes: ["the list of allowed and forbidden tools is not carried over"],
    })
  })
  test("http: bearer_token_env_var — Authorization со ссылкой, env_http_headers — ссылками, OAuth", () => {
    expect(
      ok(
        fromCodex(
          {
            url: "https://mcp.sentry.dev/mcp",
            bearer_token_env_var: "SENTRY_TOKEN",
            http_headers: { "X-Org": "acme" },
            env_http_headers: { "X-Region": "SENTRY_REGION" },
            oauth: { client_id: "cli", client_secret: "s", callback_port: 9876 },
          },
          t,
        ),
      ),
    ).toEqual({
      ok: true,
      config: {
        type: "remote",
        url: "https://mcp.sentry.dev/mcp",
        headers: { "X-Org": "acme", "X-Region": "{env:SENTRY_REGION}", Authorization: "Bearer {env:SENTRY_TOKEN}" },
        oauth: { client_id: "cli", client_secret: "s", callback_port: 9876 },
      },
      notes: [],
    })
  })
  test("ни команды, ни адреса — причина", () => {
    expect(fromCodex({ enabled: true }, t)).toEqual({
      ok: false,
      reason: "the server has neither a command nor an address",
    })
  })
})

test("имя сервера — какое принимает Buff Code", () => {
  expect(serverName("my server.v2")).toBe("my-server-v2")
  expect(serverName("ok_name-1")).toBe("ok_name-1")
  expect(serverName("!!!")).toBe("server")
})

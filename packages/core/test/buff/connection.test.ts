// Инструменты подключений (#765): подтверждения, слова для модели, универсальность описаний.
import { describe, expect, test } from "bun:test"
import { BuffConnection } from "@opencode/schema/buff-connection"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { Mcp as McpSchema } from "@opencode/schema/mcp"
import { Schema } from "effect"
import { BuffConnectionPlugin } from "../../src/buff/connection"
import { BuffConnectionText } from "../../src/buff/connection-text"

const ru = (text: string, params?: BuffI18n.Params) => BuffI18n.t("ru", text, params)
const SERVICE_WORDS = /\b(gmail|google|figma|slack|notion|jira|imap|smtp|outlook|dropbox|github|telegram|yandex)\b/i

describe("the person confirms saving and removing", () => {
  test("a local connection: run line, environment names, secret count — in Russian", () => {
    expect(
      BuffConnection.saveConfirmation(
        {
          name: "mail",
          scope: "user",
          config: {
            type: "local",
            command: ["srv", "--x"],
            environment: { TOKEN: "{secret:sec_1}", MODE: "ro" },
          },
        },
        ru,
      ),
    ).toEqual([
      "Сохранить подключение «mail» для: все проекты",
      "Запуск: srv --x",
      "Переменные окружения: TOKEN, MODE",
      "Использует введённые вами секреты: 1",
    ])
  })
  test("a remote connection: address, headers, OAuth note", () => {
    expect(
      BuffConnection.saveConfirmation(
        { name: "r", scope: "project", config: { type: "remote", url: "https://x.example/mcp", headers: { A: "1" } } },
        BuffI18n.english,
      ),
    ).toEqual([
      "Save connection «r» for this project",
      "Address: https://x.example/mcp",
      "Headers: A",
      "Sign-in through the service (OAuth) when needed",
    ])
    expect(BuffConnection.removeConfirmation({ name: "r", secrets: 2 }, ru)).toEqual([
      "Удалить подключение «r»",
      "Его секреты тоже удаляются: 2",
    ])
  })
  // #951: подключение из чата в проекте — только для этого проекта, и подтверждение об этом говорит.
  test("a connection kept for this project only names the project", () => {
    const lines = BuffConnection.saveConfirmation(
      { name: "mail", scope: "local", project: "shop", config: { type: "local", command: ["srv"] } },
      ru,
    )
    expect(lines[0]).toBe("Сохранить подключение «mail» для: только проект «shop»")
    expect(
      BuffConnection.saveConfirmation(
        { name: "mail", scope: "local", project: "shop", config: { type: "local", command: ["srv"] } },
        BuffI18n.english,
      )[0],
    ).toBe("Save connection «mail» for only the project «shop»")
  })
  test("allowed by any rule — still asked; denied stays denied", () => {
    expect(BuffConnectionPlugin.confirmed({ action: BuffConnection.SAVE_ACTION, effect: "allow" })).toBe("ask")
    expect(BuffConnectionPlugin.confirmed({ action: BuffConnection.REMOVE_ACTION, effect: "deny" })).toBe("deny")
    expect(BuffConnectionPlugin.confirmed({ action: "edit", effect: "allow" })).toBe("allow")
  })
  test("the sign-in state comes from the authorization address; the app link is the phone's return (#780)", () => {
    expect(BuffConnection.oauthState("https://a.example/authorize?client_id=x&state=st-1&code_challenge=c")).toBe(
      "st-1",
    )
    expect(BuffConnection.oauthState("https://a.example/authorize")).toBeUndefined()
    expect(BuffConnection.oauthState("not a url")).toBeUndefined()
    expect(BuffConnection.APP_LINK).toMatch(/^buff:\/\//)
  })
  test("a sign-in returns where the chat was begun: the app on a phone, the web client's /oauth on the web (#969)", () => {
    const web = "https://code.example"
    expect(BuffConnection.returnTo("phone", web)).toBe(BuffConnection.APP_LINK)
    expect(BuffConnection.returnTo("web", web)).toBe("https://code.example/oauth")
    expect(BuffConnection.returnTo("console", web)).toBeUndefined()
    expect(BuffConnection.returnTo(undefined, web)).toBeUndefined()
  })
  test("a sign-in returns to the client signing in now, not where the chat was begun (#969, R14-01)", () => {
    // The latest request of the person names its client: the web says «web», the phone app «phone»
    // by its source; a request from the window or the terminal names none — the machine's loopback.
    expect(BuffConnection.signingClient({ source: "phone", client: "web" }, "phone")).toBe("web")
    expect(BuffConnection.signingClient({ source: "phone" }, "web")).toBe("phone")
    expect(BuffConnection.signingClient({}, "phone")).toBeUndefined()
    // No request yet — the chat's birth mark is all there is.
    expect(BuffConnection.signingClient(undefined, "web")).toBe("web")
    expect(BuffConnection.signingClient(undefined, "console")).toBe("console")
  })
  test("the task a setup chat is opened with carries the client of the chat that opened it (#1105)", () => {
    // Opened from the web or the phone, the setup chat signs in back there, not on the machine's loopback.
    for (const client of ["web", "phone", undefined])
      expect(BuffConnection.signingClient(BuffConnection.signingMarks(client), undefined)).toBe(client)
    expect(BuffConnection.signingMarks("console")).toEqual({})
  })
  test("signing in to, testing, listing and describing a connection work in any chat; changing one is Setup's (#969 live check)", () => {
    // On the cloud a person adds connections in «Подключения» and signs in from a normal chat.
    for (const tool of ["auth", "test", "list", "instructions"] as const)
      expect(BuffConnectionPlugin.anyMode(BuffConnection.TOOLS[tool])).toBe(true)
    for (const tool of ["save", "script", "remove"] as const)
      expect(BuffConnectionPlugin.anyMode(BuffConnection.TOOLS[tool])).toBe(false)
    // What the model reads says so: no «Self-setup mode only» on the tools any chat may call.
    for (const tool of ["auth", "test", "list", "instructions"] as const)
      expect(BuffConnectionPlugin.descriptions[tool]).not.toMatch(/Self-setup mode only/)
    for (const tool of ["save", "script", "remove"] as const)
      expect(BuffConnectionPlugin.descriptions[tool]).toMatch(/Self-setup mode only/)
  })
  // R22-01: outside Setup the tools reach only what a chat could reach anyway — no trial call past
  // the tool path (the chat's «off», origin rules, asks), no project's connection, none switched
  // off or over the limit, none off in this chat.
  test("outside Setup: no trial call, only one's own connections that are on, here and within the limit", () => {
    const ok = { scope: "user" as const, status: "connected", off: false, trial: false }
    expect(BuffConnectionPlugin.outsideSetupProblem(ok)).toBeUndefined()
    expect(BuffConnectionPlugin.outsideSetupProblem({ ...ok, scope: "builtin" })).toBeUndefined()
    expect(BuffConnectionPlugin.outsideSetupProblem({ ...ok, status: "needs_auth" })).toBeUndefined()
    expect(BuffConnectionPlugin.outsideSetupProblem({ ...ok, trial: true })).toMatch(/Self-setup mode/)
    expect(BuffConnectionPlugin.outsideSetupProblem({ ...ok, scope: "project" })).toMatch(/project/)
    expect(BuffConnectionPlugin.outsideSetupProblem({ ...ok, scope: "local" })).toMatch(/project/)
    expect(BuffConnectionPlugin.outsideSetupProblem({ ...ok, status: "disabled" })).toMatch(/off|limit/)
    expect(BuffConnectionPlugin.outsideSetupProblem({ ...ok, off: true })).toMatch(/this chat/)
  })
  test("the skill id of a connection is a valid skill id", () => {
    expect(BuffConnection.skillID("My_Mail 2")).toBe("connection-my-mail-2")
    expect(BuffConnection.skillID("---")).toBe("connection-x")
  })
})

// #951: где сохранить, решает место разговора, а не модель.
describe("where a connection set up in a chat is kept", () => {
  test("a chat in a project keeps a new connection for that project only; outside a project — for all", () => {
    expect(BuffConnectionPlugin.scopeFor(undefined, true)).toBe("local")
    expect(BuffConnectionPlugin.scopeFor(undefined, false)).toBe("user")
  })
  test("a connection that already exists stays where it is — saving again only fixes it", () => {
    expect(BuffConnectionPlugin.scopeFor("user", true)).toBe("user")
    expect(BuffConnectionPlugin.scopeFor("project", true)).toBe("project")
    expect(BuffConnectionPlugin.scopeFor("local", false)).toBe("local")
  })
  test("the name of a built-in server is not an existing connection of the user's", () => {
    expect(BuffConnectionPlugin.scopeFor("builtin", true)).toBe("local")
  })
  test("the model hears where the connection was saved and where that can be changed", () => {
    expect(BuffConnectionText.saved("local", "shop")).toBe(
      "Saved for this project only («shop»): other projects do not see it. The user can make it available in all projects in this project's settings, MCP servers — tell them so.",
    )
    expect(BuffConnectionText.saved("user", "shop")).toBe("Saved for all projects.")
    expect(BuffConnectionText.saved("project", "shop")).toBe("Saved in the project's repository configuration.")
  })
})

describe("permission metadata", () => {
  test("a server config decoded into a schema class becomes plain JSON for the permission request (e2e bug)", () => {
    const decoded = Schema.decodeUnknownSync(McpSchema.ServerConfig)({
      type: "remote",
      url: "https://x.example/mcp",
      oauth: false,
    })
    expect(decoded instanceof McpSchema.RemoteConfig).toBe(true)
    const copy = BuffConnectionPlugin.plain(decoded)
    expect(copy instanceof McpSchema.RemoteConfig).toBe(false)
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype)
    expect(copy).toEqual({ type: "remote", url: "https://x.example/mcp", oauth: false })
  })
})

describe("what the model hears", () => {
  const tools = [
    { server: "mail", name: "search", description: "Search letters\nmore" },
    { server: "mail", name: "read" },
    { server: "other", name: "x" },
  ]
  test("the list: scope, kind, status in words, tools per connection", () => {
    const text = BuffConnectionText.list(
      [
        {
          name: "mail",
          scope: "user",
          config: { type: "local", command: ["srv"] },
          status: { status: "connected" },
        },
        {
          name: "r",
          scope: "project",
          config: { type: "remote", url: "https://x.example", oauth: false },
          status: { status: "failed", error: "fetch failed: ECONNREFUSED" },
        },
        { name: "buff", scope: "builtin", status: { status: "needs_auth", error: "Unauthorized" } },
        { name: "crm", scope: "local", config: { type: "local", command: ["srv"] }, status: { status: "connected" } },
      ],
      tools,
    )
    expect(text).toContain("- mail (all projects; local): Connected\n  tools (2): search, read")
    expect(text).toContain("- r (project repository; remote, key): Did not start: The server at this address does not respond.")
    expect(text).toContain("(fetch failed: ECONNREFUSED)")
    expect(text).toContain("- buff (built-in, not editable): Sign-in needed: Unauthorized")
    expect(text).toContain("- crm (this project only; local): Connected")
    expect(BuffConnectionText.list([], [])).toBe("No connections yet.")
  })
  // #970 (live): a connection turned off in the chat was listed as «Connected» with its tools, and
  // the model, finding no such tool, reached the service by address instead.
  test("the list says which connection the user turned off in this chat, and names no tools of it", () => {
    const text = BuffConnectionText.list(
      [
        { name: "mail", scope: "user", config: { type: "local", command: ["srv"] }, status: { status: "connected" } },
        { name: "other", scope: "user", config: { type: "local", command: ["srv"] }, status: { status: "connected" } },
      ],
      tools,
      new Set(["mail"]),
    )
    expect(text).toContain("- mail (all projects; local): Turned off by the user in this chat")
    expect(text).toContain("Do not reach the same service another way")
    expect(text).not.toContain("search, read")
    expect(text).toContain("- other (all projects; local): Connected\n  tools (1): x")
  })
  test("a status report lists tools with one-line descriptions only when connected", () => {
    expect(BuffConnectionText.status("mail", { status: "connected" }, tools.slice(0, 2))).toBe(
      "Connection «mail»: Connected. Tools (2):\n- search — Search letters\n- read",
    )
    expect(BuffConnectionText.status("mail", { status: "pending" }, [])).toBe("Connection «mail»: Connecting…")
  })
  test("a trial call result: ok or error, text shortened", () => {
    expect(
      BuffConnectionText.callResult({
        server: "mail" as never,
        tool: "search",
        isError: false,
        content: [{ type: "text", text: "3 letters" }],
      }),
    ).toBe("ok — 3 letters")
    expect(BuffConnectionText.callResult({ server: "mail" as never, tool: "x", isError: true, content: [] })).toBe(
      "error — (no details)",
    )
    const long = BuffConnectionText.callResult({
      server: "m" as never,
      tool: "x",
      isError: false,
      content: [{ type: "text", text: "a".repeat(2500) }],
    })
    expect(long.length).toBeLessThan(2100)
    expect(long.endsWith("… (shortened)")).toBe(true)
  })
  test("no service names in any tool description", () => {
    for (const text of Object.values(BuffConnectionPlugin.descriptions)) expect(text).not.toMatch(SERVICE_WORDS)
  })
})

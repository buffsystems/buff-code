import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { ClaudeBridge } from "../../../src/buff/claude/bridge"
import { ClaudeCli } from "../../../src/buff/claude/cli"
import { ClaudeEngine } from "../../../src/buff/claude/engine"
import { ClaudeErrors } from "../../../src/buff/claude/errors"
import { ClaudeHistory } from "../../../src/buff/claude/history"
import { ClaudeOneshot } from "../../../src/buff/claude/oneshot"
import { ClaudePermission } from "../../../src/buff/claude/permission"
import { Permission } from "../../../src/permission"
import { ClaudeRpcPlugin } from "../../../src/buff/claude/rpc-plugin"
import { ClaudeStatus } from "../../../src/buff/claude/status"
import { ClaudeTasks } from "../../../src/buff/claude/tasks"
import { ClaudeTasksPlugin } from "../../../src/buff/claude/tasks-plugin"
import { ClaudeTranslate } from "../../../src/buff/claude/translate"
import { BuffBackgroundStop } from "../../../src/buff/background"

// #1174: человек мог не ставить Claude Code или не войти в него.
describe("вход в Claude Code", () => {
  test("вход подпиской: способ, план и срок", () => {
    const text = JSON.stringify({
      loggedIn: true,
      authMethod: "claude.ai",
      subscriptionType: "max",
      loginExpiresAt: "2027-01-06T08:55:42.884Z",
    })
    expect(ClaudeCli.login(text, 0)).toEqual({
      state: "signed-in",
      method: "claude.ai",
      subscription: "max",
      expires: Date.parse("2027-01-06T08:55:42.884Z"),
    })
  })
  test("входа нет: код 1 или loggedIn=false", () => {
    expect(ClaudeCli.login(JSON.stringify({ loggedIn: false, authMethod: "none" }), 1)).toEqual({ state: "signed-out" })
    expect(ClaudeCli.login("", 1)).toEqual({ state: "signed-out" })
  })
  test("запуск: разрешения спрашивает Buff Code, продолжение — с сообщения истории", () => {
    const args = ClaudeCli.args({
      cwd: "/work",
      model: "haiku",
      effort: "high",
      resume: { session: "s1", at: "u1", fork: true },
      bridges: ["buff"],
    })
    expect(args.join(" ")).toContain("--permission-prompt-tool stdio")
    // Claude Code спрашивает и о том, что сам счёл бы безопасным: решают правила чата.
    expect(JSON.parse(args[args.indexOf("--settings") + 1]!).permissions.ask).toContain("Bash")
    expect(args.join(" ")).toContain("--model haiku --effort high --resume s1 --resume-session-at u1 --fork-session")
    expect(JSON.parse(args.at(-1)!)).toEqual({ mcpServers: { buff: { type: "sdk", name: "buff" } } })
  })
})

describe("отказы Claude Code", () => {
  test("вход истёк — просьба войти, не повторяется", () => {
    expect(ClaudeErrors.from({ text: "Login expired · Please run /login" }).reason._tag).toBe("Authentication")
    expect(ClaudeErrors.from({ text: "x", category: "authentication_failed" }).reason._tag).toBe("Authentication")
  })
  test("лимит плана и нехватка средств — исчерпанная квота со словами Claude Code", () => {
    const limit = ClaudeErrors.from({ text: "You've hit your weekly limit · resets Dec 20, 7pm" })
    expect(limit.reason._tag).toBe("QuotaExceeded")
    expect(limit.reason.message).toContain("resets Dec 20")
    expect(ClaudeErrors.from({ text: "Credit balance is too low" }).reason._tag).toBe("QuotaExceeded")
  })
  test("перегрузка после повторов самого Claude Code — без повтора со стороны Buff Code", () => {
    const failure = ClaudeErrors.from({ text: "API Error: Repeated 529 Overloaded errors", status: 529 })
    expect(failure.reason._tag).toBe("ProviderInternal")
    expect(failure.reason.http?.headers["x-should-retry"]).toBe("false")
  })
  test("процесс вышел посреди хода", () => {
    expect(ClaudeErrors.exited(1, "").reason._tag).toBe("Transport")
    expect(ClaudeErrors.exited(1, "Not logged in · Please run /login").reason._tag).toBe("Authentication")
  })
})

describe("разрешения Claude Code правилами Buff Code", () => {
  test("правка файла — по пути внутри проекта", () => {
    expect(ClaudePermission.request("write", { path: "/work/proj/a.txt" }, "/work/proj")).toMatchObject({
      action: "edit",
      resources: ["a.txt"],
    })
  })
  test("правка показывается как «было → стало»", () => {
    const edit = ClaudePermission.preview(
      "edit",
      { path: "/work/proj/a.txt", oldString: "one", newString: "two" },
      "/work/proj",
      "one\none\n",
    )
    expect(edit).toMatchObject({ file: "a.txt", status: "modified", additions: 1, deletions: 1 })
    expect(
      ClaudePermission.preview("write", { path: "/work/proj/n.txt", content: "x\n" }, "/work/proj", undefined),
    ).toMatchObject({ file: "n.txt", status: "added", additions: 1, deletions: 0 })
  })
  const shell = (command: string) => Effect.runPromise(ClaudePermission.shell({ command }, "/work"))
  test("команда: «всегда» запоминает её начало, как у своего инструмента", async () => {
    expect(await shell("git status -s")).toMatchObject({
      action: "shell",
      resources: ["git status -s"],
      save: ["git status *"],
      metadata: { command: "git status -s" },
    })
  })
  // #1311: «всегда» на cat пропускало без вопроса и `cat a && rm b`.
  test.each([
    ["cat a && rm b", ["cat a", "rm b"]],
    ["cat a; rm b", ["cat a", "rm b"]],
    ["cat a | xargs rm", ["cat a", "xargs rm"]],
    ["cat a\nrm b", ["cat a", "rm b"]],
    ["cat $(rm b)", ["cat $(rm b)", "rm b"]],
    ["cd sub && rm b", ["rm b"]],
  ])("составная команда спрашивается по частям: %s", async (command, resources) => {
    const wanted = await shell(command)
    expect(wanted.resources).toEqual(resources)
    const rules = [{ action: "shell", resource: "cat *", effect: "allow" as const }]
    expect(wanted.resources.some((part) => Permission.evaluate("shell", part, rules).effect === "ask")).toBe(true)
  })
  test("команда без частей показана целиком и не запоминается", async () => {
    expect(await shell("cd /etc")).toMatchObject({ resources: ["cd /etc"], save: [] })
  })
  test("вопрос человеку и ответы на него", () => {
    const input = {
      questions: [
        { question: "Which?", header: "Pick", options: [{ label: "A", description: "a" }], multiSelect: true },
      ],
    }
    expect(ClaudePermission.questions(input).questions[0]).toEqual({
      question: "Which?",
      header: "Pick",
      options: [{ label: "A", description: "a" }],
      multiple: true,
    })
    expect(ClaudePermission.answers(input, [["A", "B"]])).toEqual({ "Which?": "A, B" })
  })
})

test("Claude Code не получает апстримных OPENCODE_* (#1176)", () => {
  expect(
    ClaudeCli.environment({
      PATH: "/bin",
      BUFF_LOG_LEVEL: "info",
      OPENCODE_LOG_LEVEL: "info",
      OPENCODE_CLIENT: "desktop",
    }),
  ).toEqual({ PATH: "/bin", BUFF_LOG_LEVEL: "info" })
})

/** Как запрос модели показывает вложения: картинку и PDF содержимым, прочее — текстом с путём. */
const attachments: ClaudeHistory.Attachments = (files) =>
  files.map((file) =>
    file.mime.startsWith("image/") || file.mime === "application/pdf"
      ? { type: "media" as const, mediaType: file.mime, data: file.data, filename: file.name }
      : { type: "text" as const, text: `saved at /tmp/a/${file.name}` },
  )

describe("что из истории чата нужно движку", () => {
  const assistant = (providerState?: Record<string, unknown>) =>
    ({ type: "assistant", content: [], providerState }) as never
  const user = (text: string, files: unknown[] = []) => ({ type: "user", text, files }) as never

  test("якорь — последнего шага, который Claude Code закончил", () => {
    expect(
      ClaudeHistory.anchor([assistant({ session: "s", uuid: "u1", owner: "c" }), user("x"), assistant(undefined)]),
    ).toEqual({ session: "s", uuid: "u1", owner: "c" })
    expect(ClaudeHistory.anchor([user("x")])).toBeUndefined()
  })
  // #1175: остановленный ход человек видит в чате, а якоря у него нет — Claude Code, запущенный
  // заново от последнего законченного шага, его не знал.
  describe("ходы, которые Claude Code не закончил", () => {
    const stopped = (text: string) =>
      ({
        type: "assistant",
        content: [
          { type: "reasoning", text: "think" },
          { type: "text", text },
        ],
        error: { type: "aborted", message: "Step interrupted" },
      }) as never
    test("после якоря — запрос и написанная часть ответа, одним блоком для нового запуска", () => {
      const missed = ClaudeHistory.missed(
        [
          user("first"),
          assistant({ session: "s", uuid: "u1", owner: "c" }),
          user("write about bridges"),
          stopped("1. Logs and stones"),
          user("and now?"),
        ],
        attachments,
      )
      expect(missed?.type).toBe("text")
      const text = missed?.type === "text" ? missed.text : ""
      expect(text).toContain("write about bridges")
      expect(text).toContain("1. Logs and stones")
      expect(text).not.toContain("first")
      expect(text).not.toContain("think")
      // Новое сообщение человека — не часть блока: оно уходит своим чередом.
      expect(text).not.toContain("and now?")
    })
    test("чат без законченных шагов — с самого начала; несколько ходов — по порядку", () => {
      const missed = ClaudeHistory.missed(
        [user("one"), stopped("a"), user("two"), stopped("b"), user("three")],
        attachments,
      )
      const text = missed?.type === "text" ? missed.text : ""
      expect(text.indexOf("one")).toBeLessThan(text.indexOf("two"))
      expect(text.indexOf("a")).toBeGreaterThan(-1)
      expect(text).not.toContain("three")
    })
    test("незаконченных ходов нет — сказать нечего", () => {
      expect(
        ClaudeHistory.missed([user("x"), assistant({ session: "s", uuid: "u1", owner: "c" }), user("y")], attachments),
      ).toBe(undefined)
      expect(ClaudeHistory.missed([user("x")], attachments)).toBeUndefined()
    })
    test("#1310: пересказ — вся история до последнего ответа, законченные ответы без пометки", () => {
      const history = [
        user("first"),
        Object.assign({}, stopped("done"), { providerState: { session: "s", uuid: "u1", owner: "c" } }),
        user("second"),
        stopped("half"),
        user("new"),
      ]
      const retold = ClaudeHistory.retold(history, attachments)
      const text = retold?.type === "text" ? retold.text : ""
      expect(text).toContain("User: first\nYou: done\nUser: second\nYou (unfinished): half")
      expect(text).not.toContain("new\n")
      expect(ClaudeHistory.retold([user("x")], attachments)).toBeUndefined()
    })
    test("блок встаёт перед первым новым сообщением и только при новом запуске", () => {
      const note = { type: "text" as const, text: "NOTE" }
      const messages = [[{ type: "text" as const, text: "a" }], [{ type: "text" as const, text: "b" }]]
      expect(ClaudeEngine.withMissed(messages, note)).toEqual([[note, { type: "text", text: "a" }], messages[1]])
      expect(ClaudeEngine.withMissed(messages, undefined)).toBe(messages)
      expect(ClaudeEngine.withMissed([], note)).toEqual([])
    })
  })
  test("новое — сообщения после последнего ответа; картинка и PDF содержимым", () => {
    const fresh = ClaudeHistory.fresh(
      [
        user("old"),
        assistant({ session: "s" }),
        user("look", [
          { data: "AAAA", mime: "image/png", name: "a.png" },
          { data: "BBBB", mime: "application/pdf", name: "b.pdf" },
        ]),
      ],
      attachments,
    )
    expect(fresh).toEqual([
      [
        { type: "text", text: "look" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: "BBBB" }, title: "b.pdf" },
      ],
    ])
  })
  // #1308: видео с телефона лежало на диске, а Claude Code знал только его имя и искал файл сам.
  test("файл, который содержимым не уходит, назван с путём — и в новом сообщении, и в незаконченном ходе", () => {
    const clip = { data: "AAAA", mime: "application/octet-stream", name: "clip.mp4" }
    expect(ClaudeHistory.fresh([user("", [clip])], attachments)).toEqual([
      [{ type: "text", text: "saved at /tmp/a/clip.mp4" }],
    ])
    const stopped = { type: "assistant", content: [{ type: "text", text: "wait" }] } as never
    expect(ClaudeHistory.missed([user("see", [clip]), stopped, user("go on")], attachments)).toMatchObject({
      text: expect.stringContaining("User: see\nsaved at /tmp/a/clip.mp4"),
    })
  })
  test("не виденное — и сообщение из одних файлов; пустое сообщение — нет", () => {
    expect(ClaudeHistory.unseen([user("", [{ data: "A", mime: "image/png" }])])).toHaveLength(1)
    expect(ClaudeHistory.unseen([user("")])).toHaveLength(0)
  })
})

describe("наши инструменты для Claude Code", () => {
  const tools: ClaudeBridge.Tools = {
    list: Effect.succeed([{ name: "send_file", description: "d", inputSchema: { type: "object" } }]),
    call: (name, input, id) =>
      Effect.succeed({ content: [{ type: "text", text: `${name}:${JSON.stringify(input)}:${id}` }], error: false }),
  }
  const answer = (message: Parameters<typeof ClaudeBridge.answer>[0]) =>
    Effect.runPromise(ClaudeBridge.answer(message, tools))

  test("список и вызов, с id вызова из ответа модели", async () => {
    expect(await answer({ method: "tools/list", id: 1 })).toMatchObject({
      id: 1,
      result: { tools: [{ name: "send_file" }] },
    })
    expect(
      await answer({
        method: "tools/call",
        id: 2,
        params: { name: "send_file", arguments: { path: "a" }, _meta: { "claudecode/toolUseId": "toolu_1" } },
      }),
    ).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: 'send_file:{"path":"a"}:toolu_1' }], isError: false },
    })
  })
  test("незнакомый метод — ошибкой MCP", async () => {
    expect(await answer({ method: "resources/list", id: 3 })).toMatchObject({ error: { code: -32601 } })
  })
})

describe("разовый запрос к модели Claude Code", () => {
  test("без инструментов и без записи сессии; система и модель — из запроса", () => {
    const args = ClaudeOneshot.args({ model: "haiku", system: [{ type: "text", text: "Title only" }] })
    expect(args.join(" ")).toContain("--no-session-persistence")
    expect(args[args.indexOf("--tools") + 1]).toBe("")
    expect(args.slice(-4)).toEqual(["--model", "haiku", "--system-prompt", "Title only"])
  })
  test("одна реплика — как есть, разговор — с подписями ролей", () => {
    expect(ClaudeOneshot.prompt([{ role: "user", content: [{ type: "text", text: "hi" }] }])).toBe("hi")
    expect(
      ClaudeOneshot.prompt([
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
      ]),
    ).toBe("User: a\n\nAssistant: b")
  })
})

describe("состояние Claude Code для клиентов", () => {
  const usage = {
    subscription_type: "max",
    rate_limits: {
      five_hour: null,
      seven_day: { utilization: 37.4, resets_at: "2026-12-24T10:00:00Z" },
      seven_day_opus: { utilization: 5 },
    },
  }
  test("окна плана: пятичасового у плана может не быть, окно по модели — под своим именем", () => {
    expect(ClaudeStatus.windows(usage)).toEqual([
      { id: "week", usedPct: 37, resetAt: "2026-12-24T10:00:00Z" },
      { id: "week:opus", usedPct: 5, resetAt: null },
    ])
  })
  test("вход подпиской: план, срок, лимиты; ключ API в окружении назван", () => {
    ClaudeStatus.observed.windows.clear()
    ClaudeStatus.observed.expires = undefined
    const status = ClaudeStatus.compose({
      login: {
        state: "signed-in",
        method: "claude.ai",
        subscription: "max",
        expires: Date.parse("2027-01-06T00:00:00Z"),
      },
      inquiry: { usage, initialized: { models: [], claude_code_version: "2.1.346" } },
      env: { ANTHROPIC_API_KEY: "x" },
    })
    expect(status).toMatchObject({
      state: "signed-in",
      method: "claude.ai",
      plan: "max",
      version: "2.1.346",
      expires: "2027-01-06T00:00:00.000Z",
      apiKey: true,
    })
    expect(status.windows.map((window) => window.id)).toEqual(["week", "week:opus"])
  })
  test("расход, названный ходом, свежее опроса", () => {
    ClaudeStatus.observed.windows.clear()
    ClaudeStatus.observe("seven_day", 0.52, 1_798_000_000)
    expect(ClaudeStatus.merged(ClaudeStatus.windows(usage))[0]).toEqual({
      id: "week",
      usedPct: 52,
      resetAt: new Date(1_798_000_000_000).toISOString(),
    })
    ClaudeStatus.observed.windows.clear()
  })
  test("не установлен и без входа — без подробностей", () => {
    expect(ClaudeStatus.compose({ login: { state: "missing" }, env: {} })).toEqual({
      state: "missing",
      windows: [],
      apiKey: false,
    })
    expect(ClaudeStatus.compose({ login: { state: "signed-out" }, env: {} }).state).toBe("signed-out")
  })
  test("запущенные сессии — без тех, что ведёт сам Buff Code", () => {
    const text = JSON.stringify([
      { pid: 10, cwd: "/work/a", sessionId: "s1", name: "Task", status: "busy", startedAt: 5, kind: "interactive" },
      { pid: 11, cwd: "/work/b", sessionId: "s2", status: "idle" },
    ])
    expect(ClaudeStatus.running(text, new Set([11]))).toEqual([
      { pid: 10, session: "s1", directory: "/work/a", name: "Task", busy: true, started: 5 },
    ])
    expect(ClaudeStatus.running("not json", new Set())).toEqual([])
  })
})

describe("субагенты и фоновые команды Claude Code", () => {
  const task = (kind: "agent" | "shell"): ClaudeTasks.Info => ({
    id: "t1",
    kind,
    publicID: kind === "agent" ? "ses_child" : ClaudeTasks.shellID("t1"),
    description: "Count files",
    started: 1,
  })

  test("сообщение субагента приходит готовыми блоками: текст, размышление, вызов в словах Buff Code", () => {
    const events = ClaudeTasks.events(
      [
        { type: "thinking", thinking: "hm" },
        { type: "text", text: "Looking" },
        { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } },
      ],
      "k",
    )
    expect(events.map((event) => event.type)).toEqual([
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-end",
      "tool-input-start",
      "tool-input-end",
      "tool-call",
    ])
    expect(events.at(-1)).toMatchObject({ id: "toolu_1", name: "shell", input: { command: "ls" } })
  })

  test("служебный поиск инструментов Claude Code в ленту не попадает — ни у субагента, ни в ответе", () => {
    expect(
      ClaudeTasks.events([{ type: "tool_use", id: "toolu_2", name: "ToolSearch", input: { query: "x" } }], "k"),
    ).toEqual([])
    const message = ClaudeTranslate.message()
    const events = [
      { type: "message_start", message: { id: "m" } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_3", name: "ToolSearch" } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"x"}' } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
      { type: "message_stop" },
    ].flatMap((event) => message.push(event))
    expect(events.map((event) => event.type)).toEqual(["step-finish"])
    expect(message.finished()).toMatchObject({ reason: "tool-calls", tools: [] })
  })
  test("отметка о завершении — тем же видом, что у фоновой работы Buff Code, и не для самого Claude Code", () => {
    const agent = ClaudeTasksPlugin.notice({
      type: "finished",
      parent: "p",
      task: task("agent"),
      status: "completed",
      summary: "5",
    })
    expect(agent.metadata).toEqual({
      source: "subagent",
      childID: "ses_child",
      state: "completed",
      engine: "claude-code",
    })
    expect(agent.text).toContain('state="completed"')
    const shell = ClaudeTasksPlugin.notice({
      type: "finished",
      parent: "p",
      task: task("shell"),
      status: "stopped",
      summary: "",
    })
    expect(shell.metadata).toMatchObject({ source: "shell", shellID: "cct_t1", state: "cancelled" })
    expect(
      ClaudeHistory.fresh([{ type: "synthetic", text: shell.text, metadata: shell.metadata } as never], attachments),
    ).toEqual([])
  })
  test("«Стоп» в фоновой работе останавливает задачу у Claude Code", async () => {
    const stopped: string[] = []
    ClaudeTasks.running.set("cct_t1", { parent: "p", stop: Effect.sync(() => void stopped.push("cct_t1")) })
    const untouched = () => Effect.die("not a Buff Code job")
    const result = await Effect.runPromise(
      BuffBackgroundStop.stop(
        { job: untouched, cancel: untouched, interrupt: untouched, removeShell: untouched },
        "cct_t1",
      ),
    )
    ClaudeTasks.running.delete("cct_t1")
    expect(result).toEqual({ stopped: true })
    expect(stopped).toEqual(["cct_t1"])
  })
})

describe("модель для продолжения сессии Claude Code", () => {
  const models = [
    { value: "default", displayName: "Default", resolvedModel: "claude-opus-5-5" },
    { value: "sonnet", displayName: "Sonnet", resolvedModel: "claude-sonnet-5-5" },
    { value: "haiku", displayName: "Haiku" },
  ]
  test("та, что отвечала в сессии; её нет в списке — того же семейства; иначе первая", () => {
    expect(ClaudeRpcPlugin.pick(models, "claude-sonnet-5-5")).toBe("sonnet")
    expect(ClaudeRpcPlugin.pick(models, "claude-haiku-4-5-20251001")).toBe("haiku")
    expect(ClaudeRpcPlugin.pick(models, "something-else")).toBe("default")
    expect(ClaudeRpcPlugin.pick(models, undefined)).toBe("default")
    expect(ClaudeRpcPlugin.pick([], "claude-sonnet-5-5")).toBeUndefined()
  })
})

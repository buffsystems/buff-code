// Buff (#969): подключения человека — его MCP-серверы — из веб-клиента и телефона. Клиент видит
// настоящие поля подключения (#1185): у удалённого — адрес и имена заголовков, у запускаемого
// командой — команду, папку и имена переменных окружения; правка не теряет того, чего клиент не
// видел. Запись идёт в конфигурацию пользователя (`buff.mcp`, область user): ядро
// перечитывает её и подключает сервер на лету, а правило машины «mcp:user» разрешает его
// инструменты сразу — перезапуск не нужен. Значения заголовков и переменных машину не покидают.
import { BuffMcp } from "@opencode/schema/buff-mcp"
import { BuffMcpRules } from "../mcp-rules.js"
import { rpc, str, type Kit, type Ops } from "./api-kit.js"
import { phoneRefusal } from "./refusal.js"

/** Сервер службы, а не человека: виден, но не правится. */
const MANAGED = ["draw"]

// Имена, которыми начинаются действия службы: инструмент сервера с таким именем назывался бы как
// её действие (`external` + `directory` — `external_directory`), а машины до правил «mcp:user»
// разрешали серверы правилом «<сервер>_*», открывавшим и сами действия.
const RESERVED = [
  ...MANAGED,
  ...["session", "workflow", "external", "send", "todo", "plan", "memory", "question"],
  ...["read", "glob", "grep", "skill", "shell", "edit", "subagent", "webfetch", "websearch", "execute", "search", "goal"],
]

/** Занято ли имя службой — по тому, как движок называет пространство имён сервера. */
export function reservedName(name: string): boolean {
  return RESERVED.includes(name.replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase())
}

type Entry = BuffMcp.Entry

/** Слова команды: строки без пустых, с обрезанными краями. */
const words = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : [])) : []

/**
 * Заголовки или переменные после правки. Значений клиент не видел, только имена: `keep` называет
 * сохранённые, что остаются как были, `sent` — новые и заменённые. Без `keep` (клиент до #1185)
 * присланное заменяет всё, а не присланное оставляет всё как было. Пусто — поля нет.
 */
function merged(
  saved: Readonly<Record<string, string>> | undefined,
  sent: unknown,
  keep: unknown,
): Record<string, string> | undefined {
  const fresh =
    typeof sent === "object" && sent !== null
      ? Object.fromEntries(
          Object.entries(sent as Record<string, unknown>).flatMap(([key, value]) =>
            typeof value === "string" && key.trim() ? [[key.trim(), value] as const] : [],
          ),
        )
      : undefined
  const result = Array.isArray(keep)
    ? { ...Object.fromEntries(Object.entries(saved ?? {}).filter(([key]) => keep.includes(key))), ...fresh }
    : (fresh ?? saved ?? {})
  return Object.keys(result).length ? { ...result } : undefined
}

export function mcpOps(kit: Kit): Ops {
  const entries = async () =>
    (await rpc<Entry[] | undefined>(kit, (await kit.home()).directory, "buff.mcp", "list")) ?? []
  const managed = (entry: Entry) => entry.scope === "builtin" || MANAGED.includes(entry.name)
  // Что клиент видит: серверы человека и службы. Серверы из файлов проектов — не его настройка здесь.
  const visible = (entry: Entry) => entry.scope === "user" || entry.scope === "builtin"
  const own = async (name: string) => {
    const entry = (await entries()).find((item) => visible(item) && item.name === name)
    if (!entry) throw phoneRefusal("No such connection")
    if (managed(entry)) throw phoneRefusal("This connection is managed by the service")
    return entry
  }
  const change = async (method: string, input: Record<string, unknown>) => {
    await rpc(kit, (await kit.home()).directory, "buff.mcp", method, input)
    // Поле — для клиентов, ждавших перезапуска машины: его больше нет, состояние видно в списке.
    return { restart: false }
  }
  return {
    "mcp.servers": async () => {
      const list = (await entries()).filter(visible)
      // Сверх предела оператора (R15-02): машина открывает лишь первых по имени — экран говорит какие.
      // Первые — добавленные человеком, в их порядке (R16-02), остальные — по имени.
      const own = list.filter((entry) => !managed(entry))
      const order = own
        .filter((entry) => entry.added !== undefined)
        .toSorted((a, b) => a.added! - b.added!)
        .map((entry) => entry.name)
      const over = kit.machine.cloud
        ? BuffMcpRules.overLimit(
            own.map((entry) => entry.name),
            kit.machine.limits.mcpServersMax,
            order,
          )
        : new Set<string>()
      return {
        servers: list.map((entry) => {
          const remote = entry.config?.type === "remote" ? entry.config : undefined
          const local = entry.config?.type === "local" ? entry.config : undefined
          const service = managed(entry)
          const headers = service ? [] : Object.keys(remote?.headers ?? {})
          const environment = service ? [] : Object.keys(local?.environment ?? {})
          return {
            name: entry.name,
            scope: service ? "builtin" : "user",
            type: entry.config?.type ?? "remote",
            // Адрес сервера службы — её внутренний; человеку он ни к чему.
            ...(remote && !service ? { url: remote.url } : {}),
            enabled: entry.status.status !== "disabled",
            status: entry.status.status,
            managed: service,
            // `hasHeaders` — для клиентов до #1185; имена — чтобы форма показала, что сохранено.
            ...(headers.length ? { hasHeaders: true, headerNames: headers } : {}),
            ...(local && !service ? { command: [...local.command] } : {}),
            ...(local?.cwd && !service ? { cwd: local.cwd } : {}),
            ...(environment.length ? { environmentNames: environment } : {}),
            // Запись в файле не разобрана (#1190): видна, но форма её не откроет и не затрёт.
            ...(!entry.config && !service ? { unreadable: true } : {}),
            ...(over.has(entry.name) ? { over: true } : {}),
          }
        }),
        max: kit.machine.limits.mcpServersMax,
      }
    },
    "mcp.save": async (args) => {
      const name = str(args, "name")
      const local = args.type === "local"
      if (reservedName(name)) throw phoneRefusal("The name «{name}» is taken by the service — choose another.", { name })
      // Слова проверки имени — общие с окном (английские исходники каталога).
      let problem: [string, Record<string, string | number> | undefined] | undefined
      BuffMcp.nameProblem(name, (text, params) => ((problem = [text, params as never]), text))
      if (problem) throw phoneRefusal(problem[0], problem[1])
      const url = local ? "" : str(args, "url")
      if (!local && !/^https?:\/\/\S+$/i.test(url)) throw phoneRefusal("The address starts with https:// or http://")
      const command = local ? words(args.command) : []
      if (local && kit.machine.cloud) throw phoneRefusal("A connection started by a command works on a computer only")
      if (local && !command.length) throw phoneRefusal("Enter the command that starts the connection")
      const all = (await entries()).filter((entry) => entry.scope === "user" && !managed(entry))
      const previous = typeof args.previous === "string" && args.previous.trim() ? args.previous.trim() : undefined
      const known = all.find((entry) => entry.name === (previous ?? name))
      if (previous && !known) throw phoneRefusal("No such connection")
      // Запись, которую ядро не разобрало (#1190), человек писал руками: форма её не затирает.
      if (known && !known.config)
        throw phoneRefusal("This connection's record in the settings file cannot be read — fix it on the computer")
      // Вид подключения здесь не меняется: адрес поверх команды (клиент до #1185) стёр бы её.
      if (known?.config?.type === "local" && !local)
        throw phoneRefusal("This connection is started by a command — update the app to change it")
      if (known?.config?.type === "remote" && local)
        throw phoneRefusal("This connection connects by an address — it cannot be turned into a command")
      const max = kit.machine.limits.mcpServersMax
      if (!known && all.length >= max) throw phoneRefusal("No more connections can be added: the limit is {n}", { n: max })
      const saved = known?.config
      const config =
        local
          ? (() => {
              const environment = merged(saved?.type === "local" ? saved.environment : undefined, args.environment, args.keepEnvironment)
              const { cwd: _cwd, environment: _environment, ...rest } = saved?.type === "local" ? saved : { type: "local" as const, command }
              const cwd = typeof args.cwd === "string" ? args.cwd.trim() : (saved?.type === "local" ? saved.cwd : undefined)
              return { ...rest, type: "local" as const, command, ...(cwd ? { cwd } : {}), ...(environment ? { environment } : {}) }
            })()
          : (() => {
              const headers = merged(saved?.type === "remote" ? saved.headers : undefined, args.headers, args.keepHeaders)
              const { headers: _headers, ...rest } = saved?.type === "remote" ? saved : { type: "remote" as const, url }
              return { ...rest, type: "remote" as const, url, ...(headers ? { headers } : {}) }
            })()
      return change("save", {
        scope: "user",
        name,
        config,
        ...(previous && previous !== name ? { previous: { scope: "user", name: previous } } : {}),
      })
    },
    "mcp.remove": async (args) => change("remove", { scope: "user", name: (await own(str(args, "name"))).name }),
    "mcp.enable": async (args) =>
      change("enable", { scope: "user", name: (await own(str(args, "name"))).name, enabled: args.enabled === true }),
  }
}

// Buff (#969): что человек делает с чатом из списка — удалить, перенести в проект и из него,
// закрепить, сменить значок, убрать в архив, ответвить, выгрузить файлом — и поиск по сказанному.
import { BuffExport } from "@opencode/schema/buff-export"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffSearch } from "@opencode/schema/buff-search"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { BuffLocale } from "../locale.js"
import { chatsRoot, data, rpc, str, within, type Kit, type Ops } from "./api-kit.js"
import { phoneRefusal } from "./refusal.js"

/** Переводчик на язык команды (`args.lang`); без языка — язык машины. */
export const languageOf = (args: Record<string, unknown>): BuffI18n.T =>
  args.lang === "ru" || args.lang === "en" ? (text, params) => BuffI18n.t(args.lang as "ru" | "en", text, params) : BuffLocale.t

/** Сколько чатов отдаёт один ответ поиска, пока оператор не назвал своего предела (`searchPageMax`). */
export const SEARCH_PAGE_MAX = 50

/** Каталог чата → его проект для клиента: null — вне проектов (дом машины и всё, что не проект). */
export function projectOfDirectory(
  directory: string | undefined,
  home: { project: string; directory: string },
  projects: readonly { id: string; canonical: string }[],
  /** Папка чатов вне проектов облачной машины (#1049): чат в ней — вне проектов. */
  chats?: string,
): string | null {
  if (!directory || directory === home.directory) return null
  if (chats && directory.startsWith(`${chats}/`)) return null
  // Самый глубокий проект, внутри которого лежит каталог: чат мог начаться в его подпапке.
  const inside = projects
    .filter((p) => p.id !== home.project && within(p.canonical, directory))
    .toSorted((a, b) => b.canonical.length - a.canonical.length)[0]
  return inside?.id ?? null
}

export function chatOps(kit: Kit): Ops {
  const running = async (session: string) =>
    kit.call("GET", "/api/session/active").then(
      (r) => Object.hasOwn(data<Record<string, unknown>>(r) ?? {}, session),
      () => false,
    )
  const mark = async (type: "pin" | "archive", args: Record<string, unknown>) => {
    const home = await kit.home()
    await rpc(kit, home.directory, "buff.session-marks", "change", {
      type,
      sessionID: str(args, "session"),
      on: args.on === true,
    })
    return {}
  }
  return {
    "session.remove": async (args) => {
      await kit.call("DELETE", `/api/session/${str(args, "session")}`)
      return {}
    },
    // Перенос в проект или из него (project: null — в дом машины). Работающий чат не переносится:
    // его ход идёт в прежней папке.
    "session.move": async (args) => {
      const session = str(args, "session")
      // #1049: вынутый из проекта чат облачной машины — в своей новой папке, как новый чат вне проектов.
      const named = args.project === null ? null : str(args, "project")
      const loose = named === null || (kit.machine.cloud && named === (await kit.home()).project)
      const directory = loose ? (await kit.looseChat()).canonical : (await kit.project(named!)).canonical
      if (await running(session)) throw phoneRefusal("The chat is working — wait for it to finish or stop it")
      await kit.call("POST", `/api/session/${session}/move`, { body: { directory } })
      return {}
    },
    "session.pin": (args) => mark("pin", args),
    "session.archive": (args) => mark("archive", args),
    // Свой значок чата (#1241): без `icon` — вернуть обычный. Что за значок, проверяет ядро.
    "session.icon": async (args) => {
      const icon = args.icon === undefined || args.icon === null ? undefined : args.icon
      const home = await kit.home()
      await rpc(kit, home.directory, "buff.session-marks", "change", {
        type: "icon",
        sessionID: str(args, "session"),
        ...(icon ? { icon } : {}),
      })
      return {}
    },
    // Недавно выбранные значки (#1263): ими начинается выбор значка в любом клиенте.
    "icons.recent": async () => {
      const home = await kit.home()
      const marks = await rpc<BuffSessionMarks.State | undefined>(kit, home.directory, "buff.session-marks", "get")
      return { icons: marks ? BuffSessionMarks.recentIcons(marks) : [] }
    },
    // Ветка: история до сообщения (вся, если оно не названо) — новым чатом с именем по исходному.
    "session.fork": async (args) => {
      const session = str(args, "session")
      const made = data<{ id: string; title?: string }>(
        await kit.call("POST", `/api/session/${session}/fork`, {
          body: typeof args.before === "string" && args.before ? { before: args.before } : {},
        }),
      )
      const from = data<{ title?: string }>(await kit.call("GET", `/api/session/${session}`).catch(() => ({ data: {} })))
      const title = languageOf(args)("Branch: {title}", { title: from?.title || made.title || "" }).trim()
      await kit.call("PATCH", `/api/session/${made.id}`, { body: { title } }).catch(() => undefined)
      return { session: { id: made.id } }
    },
    // Выгрузка чата файлом (#969, #1122): собирает служба машины `buff.export` — вся переписка,
    // без догрузки на клиенте. `work` — с работой агента; Markdown и JSON — текстом, PDF — байтами.
    "session.export": async (args) => {
      const format = BuffExport.FORMATS.find((known) => known === args.format)
      if (!format) throw phoneRefusal("The format is md, json or pdf")
      const home = await kit.home()
      const file = await rpc<{ name: string; mime: string; data: string }>(kit, home.directory, "buff.export", "file", {
        session: str(args, "session"),
        format,
        work: args.work === true,
        ...(args.lang === "ru" || args.lang === "en" ? { lang: args.lang } : {}),
      })
      return format === "pdf"
        ? { name: file.name, mime: file.mime, data: file.data }
        : { name: file.name, mime: file.mime, text: Buffer.from(file.data, "base64").toString("utf8") }
    },
    // Поиск по тексту переписки, страницами (#1032): `limit` чатов (не больше предела машины),
    // `after` — курсор прошлой страницы, в ответе `next` (null — страница последняя). Слишком
    // короткий запрос — пустая выдача, без отказа: клиент ищет по мере набора.
    search: async (args) => {
      const query = typeof args.query === "string" ? args.query : ""
      if (BuffSearch.problem(query)) return { results: [], next: null }
      const home = await kit.home()
      const [found, projects] = await Promise.all([
        rpc<BuffSearch.Page | undefined>(kit, home.directory, "buff.search", "page", {
          query: query.trim(),
          limit: BuffSearch.limitOf(args.limit, kit.machine.limits.searchPageMax ?? SEARCH_PAGE_MAX),
          ...(typeof args.after === "string" && args.after ? { after: args.after } : {}),
        }),
        kit.projects().catch(() => []),
      ])
      return {
        results: (found?.results ?? []).map((hit) => ({
          session: hit.sessionID,
          title: hit.title ?? "",
          project: projectOfDirectory(hit.directory, home, projects, kit.machine.cloud ? chatsRoot(kit.machine) : undefined),
          message: hit.messageID,
          role: hit.role,
          time: hit.time,
          fragment: hit.fragment,
          more: hit.more,
        })),
        next: found?.next ?? null,
      }
    },
  }
}

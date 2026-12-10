export * as BuffOfficeLazy from "./office-lazy.js"

import { Office } from "@opencode/office"

/**
 * Ленивые инструменты Office (#1126): двенадцать инструментов Word, Excel и PowerPoint — около
 * 7 тыс. токенов в каждом запросе, а нужны они в редком чате. Чат видит инструменты приложения
 * с того момента, как загрузил его навык: навык и учит ими пользоваться. Навыки в списке остаются
 * всегда — по ним модель и узнаёт, что файл Office ей по силам. Тогда же запускается и сам сервер
 * приложения (#1128): в папке, где Office не трогали, его процессов нет.
 */

/** Инструмент, которым модель загружает навык. */
export const SKILL_TOOL = "skill"

type Messages = readonly { readonly content: readonly unknown[] }[]

const appOf = (tool: string) => Office.APPS.find((app) => tool.startsWith(`${app}_`))

/** Инструменты встроенных серверов Office, которых чат не видит: навык приложения не загружен. */
export function hidden(tools: readonly string[], builtin: ReadonlySet<string>, opened: ReadonlySet<string>): string[] {
  return tools.filter((tool) => {
    const app = appOf(tool)
    return app !== undefined && builtin.has(app) && !opened.has(app)
  })
}

/** Приложения, чьи навыки загружены в этой истории. */
export function loaded(messages: Messages): string[] {
  return messages.flatMap((message) =>
    message.content.flatMap((part) => {
      if (typeof part !== "object" || part === null) return []
      const call = part as { type?: unknown; name?: unknown; input?: unknown }
      if (call.type !== "tool-call" || call.name !== SKILL_TOOL) return []
      const id = (call.input as { id?: unknown } | null | undefined)?.id
      return typeof id === "string" && Office.isApp(id) ? [id] : []
    }),
  )
}

/** То же по сохранённой истории чата: удачные вызовы инструмента навыков. */
export function loadedIn(entries: readonly unknown[]): string[] {
  return entries.flatMap((entry) => {
    const content = (entry as { content?: unknown } | null)?.content
    if (!Array.isArray(content)) return []
    return content.flatMap((part) => {
      const tool = part as { type?: unknown; name?: unknown; state?: { status?: unknown; input?: unknown } } | null
      if (tool?.type !== "tool" || tool.name !== SKILL_TOOL || tool.state?.status !== "completed") return []
      const id = (tool.state.input as { id?: unknown } | null | undefined)?.id
      return typeof id === "string" && Office.isApp(id) ? [id] : []
    })
  })
}

type Servers = readonly { readonly name: string; readonly status: { readonly status: string } }[]

/**
 * Запуск сервера приложения закончен: его инструменты уже в реестре — или сервер отказал и ждать
 * нечего. Одного «подключился» мало: инструменты попадают в реестр чуть позже.
 */
export function started(tools: readonly string[], servers: Servers, app: string): boolean {
  if (tools.some((tool) => tool.startsWith(`${app}_`))) return true
  const status = servers.find((server) => server.name === app)?.status.status
  return status !== undefined && status !== "pending" && status !== "connected"
}

/** Память о чатах: какие навыки Office в каком загружены. История чата её восстанавливает. */
export function make() {
  const sessions = new Map<string, Set<string>>()
  const open = (session: string, skill: string) => {
    if (!Office.isApp(skill)) return
    const apps = sessions.get(session) ?? new Set<string>()
    sessions.set(session, apps.add(skill))
  }
  return {
    open,
    hidden: (session: string, tools: readonly string[], builtin: ReadonlySet<string>, messages: Messages) => {
      for (const app of loaded(messages)) open(session, app)
      return hidden(tools, builtin, sessions.get(session) ?? new Set())
    },
  }
}

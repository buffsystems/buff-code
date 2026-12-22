// Строка чата для списков телефона (#1144): тот же вид, что у `sessions.list` и `chats.list`, но
// одного чата — служба шлёт её телефонам событием, когда чат появился или изменился, и телефон
// вливает её в свои списки, не переспрашивая.
import type { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { data, heldOf, isChatFolder, rpc, sessionOrigin, type Kit, type ProjectRow } from "./api-kit.js"
import { importedOf, runOf } from "./api-machine.js"

export const CHATS_STREAM = "bc.chats"

/** Проект, как его даёт `projects.list`. */
export interface ProjectLine {
  id: string
  name: string
  directory: string
  updated: number
  sessions: number
  color?: string
  description?: string
}

/** Чат, как его дают `sessions.list` (поля сессии) и `chats.list` (`project`, `branchOf`). */
export interface ChatLine {
  id: string
  title: string
  /** null — чат вне проектов (как в `chats.list`). */
  project: string | null
  /** Проект движка, в чьём `sessions.list` чат стоит: у чата вне проектов — дом машины или папка чата. */
  projectID: string
  created: number
  updated: number
  origin: "phone" | "console" | "window"
  running: boolean
  waiting?: boolean
  /** Ход закончен, а фоновая работа чата ещё идёт (#1215): он продолжит сам. */
  background?: boolean
  /** Сколько фоновых задач у чата (#1226) — и пока ход идёт. */
  backgroundTasks?: number
  agent?: string
  branchOf?: string
  imported?: string
  run?: { automation: string; title: string }
}

/**
 * Что сказать телефонам о чате. `project` — у нового чата или перенесённого: телефон мог ещё не
 * знать его проекта. `gone` — чата в списках больше нет: удалён, в архиве или побочный диалог.
 */
export type ChatPush = { type: "chat"; chat: ChatLine; project?: ProjectLine } | { type: "gone"; id: string }

interface SessionRow {
  id: string
  title?: string
  projectID: string
  parentID?: string
  agent?: string
  fork?: { sessionID?: string }
  metadata?: Record<string, unknown>
  location?: { directory?: string }
  time: { created: number; updated: number; archived?: number }
}

/** Сколько уровней помощников над сессией поднимается строка: она — строка корневого чата. */
const NESTED_MAX = 4

/** Строка чата, к которому относится сессия (помощник — к своему чату). */
export async function chatPush(kit: Kit, session: string, withProject: boolean): Promise<ChatPush> {
  const root = await rootOf(kit, session)
  if (!root) return { type: "gone", id: session }
  const home = await kit.home()
  const [marks, active, background, projects] = await Promise.all([
    rpc<BuffSessionMarks.State | undefined>(kit, home.directory, "buff.session-marks", "get").catch(() => undefined),
    kit.working(),
    kit.background(),
    kit.projects().catch(() => [] as ProjectRow[]),
  ])
  if (root.time.archived || putAway(marks).has(root.id)) return { type: "gone", id: root.id }
  const running = active.has(root.id)
  const place = projects.find((p) => p.id === root.projectID)
  // Список проектов не прочитался — чат остаётся в своём проекте, а не уходит из него.
  const outside = root.projectID === home.project || (!!place && isChatFolder(kit.machine, place.canonical))
  const chat: ChatLine = {
    id: root.id,
    title: root.title ?? "",
    project: outside ? null : root.projectID,
    projectID: root.projectID,
    created: root.time.created,
    updated: root.time.updated,
    origin: sessionOrigin(root.metadata?.origin),
    running,
    ...(running && (await waits(kit, root)) ? { waiting: true } : {}),
    ...heldOf(background, root.id, running),
    ...(root.agent ? { agent: root.agent } : {}),
    ...(root.fork?.sessionID ? { branchOf: root.fork.sessionID } : {}),
    ...importedOf(root.metadata),
    ...runOf(root.metadata),
  }
  // Проект — как его перечисляет `projects.list`: дом машины там есть, папки чатов облачной — нет.
  if (!withProject || !place || isChatFolder(kit.machine, place.canonical)) return { type: "chat", chat }
  return { type: "chat", chat, project: await projectLine(kit, place, putAway(marks)) }
}

/** Чаты, которых нет в списках (#1219): архив и побочные диалоги — отметки, а не поле сессии. */
export const putAway = (marks: BuffSessionMarks.State | undefined): ReadonlySet<string> =>
  new Set([...(marks?.archived ?? []), ...(marks?.sides ?? [])])

/** Проект для `projects.list` и для строки нового чата; `away` — чаты, которых в его списке нет. */
export async function projectLine(kit: Kit, p: ProjectRow, away: ReadonlySet<string>): Promise<ProjectLine> {
  const page = (await kit.call("GET", "/api/session", {
    query: { project: p.id, limit: 200, order: "desc" },
  })) as { data: SessionRow[] }
  return {
    id: p.id,
    name: p.name ?? p.canonical.split("/").pop() ?? p.canonical,
    directory: p.canonical,
    updated: p.time.updated,
    sessions: page.data.filter((x) => !x.parentID && !x.time.archived && !away.has(x.id)).length,
    // Цвет проекта (#969) — когда он задан; старый клиент поля не читает.
    ...(p.icon?.color ? { color: p.icon.color } : {}),
    // Пояснение (#1008) — для человека, модели не передаётся.
    ...(p.description ? { description: p.description } : {}),
  }
}

async function rootOf(kit: Kit, session: string): Promise<SessionRow | undefined> {
  const read = (id: string) =>
    kit.call("GET", `/api/session/${id}`).then(
      (r) => data<SessionRow | undefined>(r),
      () => undefined,
    )
  const climb = async (row: SessionRow | undefined, left: number): Promise<SessionRow | undefined> =>
    row?.parentID && left > 0 ? climb(await read(row.parentID), left - 1) : row
  return climb(await read(session), NESTED_MAX)
}

/** Ждёт ли чат человека — разрешения или ответа, своего или помощника (как в списках). */
async function waits(kit: Kit, chat: SessionRow): Promise<boolean> {
  const directory = chat.location?.directory ?? (await kit.directoryOf(chat.id))
  const asked = (route: string) =>
    kit.call("GET", route, { query: { "location[directory]": directory } }).then(
      (r) => {
        const got = data<unknown>(r)
        return (Array.isArray(got) ? (got as { sessionID?: string }[]) : []).flatMap((x) =>
          x.sessionID ? [x.sessionID] : [],
        )
      },
      () => [] as string[],
    )
  const ids = (await Promise.all([asked("/api/permission/request"), asked("/api/form")])).flat()
  if (ids.includes(chat.id)) return true
  const parents = await Promise.all(
    ids.map((id) =>
      kit.call("GET", `/api/session/${id}`).then(
        (r) => data<SessionRow | undefined>(r)?.parentID,
        () => undefined,
      ),
    ),
  )
  return parents.includes(chat.id)
}

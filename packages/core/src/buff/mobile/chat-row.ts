// Строка чата для списков телефона (#1144): тот же вид, что у `sessions.list` и `chats.list`, но
// одного чата — служба шлёт её телефонам событием, когда чат появился или изменился, и телефон
// вливает её в свои списки, не переспрашивая.
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { data, heldOf, isChatFolder, projectName, rpc, sessionOrigin, unreadOf, type Kit, type ProjectRow } from "./api-kit.js"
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
  /** Сколько ответов пришло с последнего просмотра (#1233) — на любом клиенте человека. */
  unread?: number
  /** Закреплён ли (#1241) — сказано всегда: строка старше этого поля о закреплении не знает. */
  pinned: boolean
  /** Место среди закреплённых. */
  pinOrder?: number
  /** Свой значок чата (#1241); нет — обычный. */
  icon?: BuffSessionMarks.Icon
  agent?: string
  branchOf?: string
  imported?: string
  run?: { automation: string; title: string }
}

/**
 * Что сказать телефонам о чате. `project` — у нового чата или перенесённого: телефон мог ещё не
 * знать его проекта. `gone` — чата в списках больше нет: удалён, в архиве или побочный диалог.
 * `project` сам по себе (#1235) — проект переименовали или перекрасили; телефон старше такой записи не знает
 * и пропускает её.
 */
export type ChatPush =
  | { type: "chat"; chat: ChatLine; project?: ProjectLine }
  | { type: "gone"; id: string }
  | { type: "project"; project: ProjectLine }

interface SessionRow {
  id: string
  title?: string
  projectID: string
  parentID?: string
  agent?: string
  fork?: { sessionID?: string }
  metadata?: Record<string, unknown>
  unread?: number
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
  // Ход чата закончен, а его фоновый помощник может ждать ответа (#1232) — спрашивается и тогда.
  const atWork = running || background.has(root.id)
  const waiting =
    atWork && (await waitingChats(kit, [root.location?.directory ?? (await kit.directoryOf(root.id))])).has(root.id)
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
    ...(waiting ? { waiting: true } : {}),
    ...heldOf(background, root.id, running),
    ...unreadOf(root),
    pinned: false,
    ...BuffSessionMarks.markOf(marks, root.id),
    ...(root.agent ? { agent: root.agent } : {}),
    ...(root.fork?.sessionID ? { branchOf: root.fork.sessionID } : {}),
    ...importedOf(root.metadata),
    ...runOf(root.metadata),
  }
  // Проект — как его перечисляет `projects.list`: дом машины там есть, папки чатов облачной — нет.
  if (!withProject || !place || isChatFolder(kit.machine, place.canonical)) return { type: "chat", chat }
  return { type: "chat", chat, project: await projectLine(kit, place, putAway(marks)) }
}

/** Изменившийся проект (#1235); null — в списке проектов его нет: удалён или папка чата. */
export async function projectPush(kit: Kit, id: string): Promise<ChatPush | null> {
  const [home, projects] = await Promise.all([kit.home(), kit.projects()])
  const place = projects.find((p) => p.id === id)
  if (!place || isChatFolder(kit.machine, place.canonical)) return null
  const marks = await rpc<BuffSessionMarks.State | undefined>(kit, home.directory, "buff.session-marks", "get").catch(
    () => undefined,
  )
  return { type: "project", project: await projectLine(kit, place, putAway(marks)) }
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
    name: projectName(p),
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

interface Placed {
  id: string
  parentID?: string
  location?: { directory?: string }
}

/** Папки сессий, чей ход идёт: движок держит их открытыми, спросить их ничего не стоит (#1080). */
export const foldersAtWork = (rows: readonly Placed[], active: ReadonlySet<string>): string[] =>
  rows.flatMap((x) => (active.has(x.id) && x.location?.directory ? [x.location.directory] : []))

/**
 * Чаты, которые ждут человека (#1232), — одно правило для списков и для строки, уходящей телефонам:
 * запрос разрешения или вопрос в одной из папок — самого чата или его помощника на любой глубине —
 * и диалог, ждущий ответа в самом Claude Code. `known` — уже прочитанные сессии.
 */
export async function waitingChats(
  kit: Kit,
  directories: readonly string[],
  known: readonly Placed[] = [],
): Promise<ReadonlySet<string>> {
  const asked = (route: string, directory: string) =>
    kit.call("GET", route, { query: { "location[directory]": directory } }).then(
      (r) => {
        const got = data<unknown>(r)
        return (Array.isArray(got) ? (got as { sessionID?: string }[]) : []).flatMap((x) =>
          x.sessionID ? [x.sessionID] : [],
        )
      },
      () => [] as string[],
    )
  const [claude, ...asks] = await Promise.all([
    kit.waitingInClaude(),
    ...[...new Set(directories)].flatMap((d) => [asked("/api/permission/request", d), asked("/api/form", d)]),
  ])
  const parents = new Map(known.map((x) => [x.id, x.parentID]))
  const parentOf = async (id: string) =>
    parents.has(id)
      ? parents.get(id)
      : kit.call("GET", `/api/session/${id}`).then(
          (r) => data<SessionRow | undefined>(r)?.parentID,
          () => undefined,
        )
  const top = async (id: string, left: number): Promise<string> => {
    const parent = left > 0 ? await parentOf(id) : undefined
    return parent ? top(parent, left - 1) : id
  }
  return new Set([...claude, ...(await Promise.all([...new Set(asks.flat())].map((id) => top(id, NESTED_MAX))))])
}

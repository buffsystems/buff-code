// Buff (#969): что машина говорит о себе и один список чатов по всем проектам. Клиент узнаёт по
// `machine.info` уровень API (движок без этой команды отвечает отказом — это уровень 1) и дом
// машины: чат без проекта идёт в нём, поэтому проект дома клиент за проект не показывает.
import path from "node:path"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { BuffChatImport } from "@opencode/schema/buff-chat-import"
import { BuffAutomation } from "@opencode/schema/buff-automation"
import { BuffSubscription } from "@opencode/schema/buff-subscription"
import { markOf } from "../chat-import/build.js"
import { foldersAtWork, waitingChats } from "./chat-row.js"
import { data, heldOf, isChatFolder, rpc, unreadOf, type Kit, type Machine, type MachineLimits, type Ops, type TierWords } from "./api-kit.js"

/** Подставляется при сборке. */
declare const OPENCODE_VERSION: string

/** Уровень API машины: 2 — команды веб-клиента (#969), 3 — плагины чатов `plugins.*` (#595), 4 — импорт переписок `imports.*` (#973), 5 — `session.export` в PDF и с работой агента (#1122), 6 — перенос настроек Claude Code и Codex `harness.*` (#1138), 7 — откат к сообщению: предпросмотр `buff.turn.preview` и `session.undo` с `files` (#1159). */
export const API_LEVEL = 7
/** Папка проектов в доме машины. */
export const PROJECTS_DIR = "projects"

// Пределы машины, пока оператор не прислал своих: те же значения, что у настроек установки
// (f/config/chat_*). На облачной машине их заменяет BUFF_CLOUD_LIMITS.
const LIMITS: MachineLimits = {
  uploadMaxBytes: 20 * 1024 * 1024,
  memoryMaxChars: 8000,
  mcpServersMax: 10,
  importMaxBytes: 2 * 1024 * 1024 * 1024,
}

const whole = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback

const text = (value: unknown) => (typeof value === "string" ? value : undefined)

/** Слова уровней от оператора (#1052): JSON-список `{id, name: {ru, en}, hint: {ru, en}}`. Сломанное
 *  целиком — нет слов; сломанная запись пропускается. Нет английского — русское; нет подсказки — пустая. */
function tiersOf(raw: string | undefined): TierWords[] | undefined {
  const parsed: unknown = (() => {
    try {
      return JSON.parse(raw || "null")
    } catch {
      return null
    }
  })()
  if (!Array.isArray(parsed)) return undefined
  return parsed.flatMap((entry: unknown): TierWords[] => {
    const t = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>
    const name = (t.name && typeof t.name === "object" ? t.name : {}) as Record<string, unknown>
    const hint = (t.hint && typeof t.hint === "object" ? t.hint : {}) as Record<string, unknown>
    const id = text(t.id)
    const ru = text(name.ru)
    if (!id || !ru) return []
    return [{ id, name: { ru, en: text(name.en) || ru }, hint: { ru: text(hint.ru) ?? "", en: text(hint.en) ?? "" } }]
  })
}

/** Уровни подписки Buff, которые компьютер показывает своими моделями (#1097); не вошёл или сбой — нет. */
async function accountTiers(kit: Kit, directory: string): Promise<TierWords[] | undefined> {
  const got = await rpc<BuffSubscription.TierNames>(kit, directory, "buff.subscription", "tiers").catch(() => undefined)
  const list = (got?.tiers ?? []).map((t) => ({
    id: t.id,
    name: { ru: t.name, en: t.nameEn || t.name },
    hint: { ru: "", en: "" },
    provider: BuffSubscription.PROVIDER,
  }))
  return list.length ? list : undefined
}

/** Пределы, как их прислал оператор (BUFF_CLOUD_LIMITS): только названные им, без своих значений движка. */
export function sentLimits(env: Record<string, string | undefined>): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(env.BUFF_CLOUD_LIMITS || "{}")
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** Машина по окружению: BUFF_CLOUD=1 — облачная; BUFF_CLOUD_LIMITS — JSON пределов от оператора;
 *  BUFF_CLOUD_TIERS — названия и подсказки уровней (#1052). */
export function machineOf(env: Record<string, string | undefined>, home: string): Machine {
  const sent = sentLimits(env)
  const tiers = tiersOf(env.BUFF_CLOUD_TIERS)
  const cloud = env.BUFF_CLOUD === "1"
  return {
    home,
    cloud,
    ...(tiers ? { tiers } : {}),
    limits: {
      uploadMaxBytes: cloud ? whole(sent.uploadMaxBytes, LIMITS.uploadMaxBytes) || LIMITS.uploadMaxBytes : 0,
      memoryMaxChars: whole(sent.memoryMaxChars, LIMITS.memoryMaxChars) || LIMITS.memoryMaxChars,
      mcpServersMax: whole(sent.mcpServersMax, LIMITS.mcpServersMax),
      importMaxBytes: whole(sent.importMaxBytes, LIMITS.importMaxBytes) || LIMITS.importMaxBytes,
      // Превью картинок (#1033): названо оператором — его число, иначе свои значения движка.
      ...(whole(sent.thumbSide, 0) ? { thumbSide: whole(sent.thumbSide, 0) } : {}),
      ...(whole(sent.thumbSourceMaxBytes, 0) ? { thumbSourceMaxBytes: whole(sent.thumbSourceMaxBytes, 0) } : {}),
      // Страница поиска (#1032): названа оператором — его число, иначе своё значение движка.
      ...(whole(sent.searchPageMax, 0) ? { searchPageMax: whole(sent.searchPageMax, 0) } : {}),
      // Порог сворачивания вставки в «[Текст N]» (#1146): назван оператором — его число, иначе своё у клиентов.
      ...(whole(sent.pasteFoldLines, 0) ? { pasteFoldLines: whole(sent.pasteFoldLines, 0) } : {}),
      ...(whole(sent.pasteFoldChars, 0) ? { pasteFoldChars: whole(sent.pasteFoldChars, 0) } : {}),
    },
  }
}

/** Чат пришёл из другого ИИ-сервиса (#973): его имя — «ChatGPT». */
export const importedOf = (metadata: unknown): { imported?: string } => {
  const mark = markOf(metadata)
  return mark ? { imported: BuffChatImport.SOURCE_NAMES[mark.source] } : {}
}

/** A run of an automation (#1100): the clients fold an automation's runs into one row. */
export const runOf = (metadata: unknown): { run?: { automation: string; title: string } } => {
  const mark = BuffAutomation.runMark(metadata)
  return mark ? { run: { automation: mark.automation, title: mark.title } } : {}
}

export const projectsRoot = (machine: Machine) => path.join(machine.home, PROJECTS_DIR)

interface ChatRow {
  metadata?: Record<string, unknown>
  id: string
  parentID?: string
  projectID: string
  title?: string
  fork?: { sessionID: string }
  unread?: number
  time: { created: number; updated: number; archived?: number }
  location?: { directory?: string }
}

/** Закреплённые и чаты со своим значком, которых нет среди `known`; удалённый чат пропускается. */
async function markedChats(
  kit: Kit,
  marks: BuffSessionMarks.State | undefined,
  known: ReadonlySet<string>,
): Promise<ChatRow[]> {
  const ids = [...new Set([...(marks?.pinned ?? []), ...Object.keys(marks?.icons ?? {})])]
  const found = await Promise.all(
    ids
      .filter((id) => !known.has(id))
      .map((id) =>
        kit.call("GET", `/api/session/${id}`).then(
          (reply) => data<ChatRow | undefined>(reply),
          () => undefined,
        ),
      ),
  )
  return found.filter((x): x is ChatRow => Boolean(x?.id))
}

export function machineOps(kit: Kit): Ops {
  return {
    "machine.info": async () => {
      const home = await kit.home()
      // Названия облачных уровней (#1052) — от оператора; уровни подписки Buff на компьютере (#1097) —
      // от подписки: модели названы на языке компьютера, клиент показывает их на своём.
      const tiers = kit.machine.tiers ?? (kit.machine.cloud ? undefined : await accountTiers(kit, home.directory))
      return {
        api: API_LEVEL,
        // Какой это выпуск (#1296) — для журнала, который человек присылает с телефона.
        ...(typeof OPENCODE_VERSION === "string" ? { version: OPENCODE_VERSION } : {}),
        cloud: kit.machine.cloud,
        home,
        projectsRoot: projectsRoot(kit.machine),
        limits: kit.machine.limits,
        // Часы машины (R15-01): на облачной — пояс человека (TZ); расписание без своего пояса — по ним.
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(tiers ? { tiers } : {}),
        // Новому чату имя даёт клиент (#1218): команду можно повторить, второго чата не будет.
        namedChats: true,
        // Команда под номером (`once`) выполняется один раз (#1230): клиент повторяет её до ответа.
        onceCommands: true,
        // Закрепление и свои значки чатов (#1241): они в строках списков, команда `session.icon`.
        chatMarks: true,
        // Чаты для улучшения модели (#1237): команды `improve.*` и новости `improve`.
        improve: true,
        // Уведомления чата, проекта или компьютера выключаются с телефона (#1243): команды `notices.*`.
        ...(kit.mutes ? { mutes: true } : {}),
        // Файлы мимо канала (#1080): машина берёт и отдаёт их через шлюз файлов установки.
        ...(kit.door ? { files: true } : {}),
        // Части файлов посылками (#1212): сопряжённый компьютер берёт и отдаёт их мимо канала.
        ...(kit.parcels ? { parcels: true } : {}),
      }
    },
    // Чаты всех проектов одним списком, свежие первыми. `project` не назван — все; null — только
    // вне проектов; id — этого проекта. Сабагенты и побочные диалоги в список не входят.
    "chats.list": async (args) => {
      const home = await kit.home()
      const loose = args.project === null
      const wanted = loose ? undefined : typeof args.project === "string" ? args.project : undefined
      if (wanted && wanted !== home.project) await kit.project(wanted)
      // #1049: вне проектов — дом машины и папки чатов облачной машины (у каждой свой проект движка).
      const folders = kit.machine.cloud
        ? new Set(
            (await kit.projects().catch(() => []))
              .filter((p) => isChatFolder(kit.machine, p.canonical))
              .map((p) => p.id),
          )
        : new Set<string>()
      const outside = (id: string) => id === home.project || folders.has(id)
      const limit = Number(args.limit ?? 50)
      const read = (cursor?: string) =>
        kit.call("GET", "/api/session", {
          query: {
            ...(wanted ? { project: wanted } : loose && !folders.size ? { project: home.project } : {}),
            limit,
            order: "desc",
            ...(cursor ? { cursor } : {}),
          },
        }) as Promise<{ data: ChatRow[]; cursor?: { next?: string } }>
      const [first, active, background, marks] = await Promise.all([
        read(typeof args.cursor === "string" ? args.cursor : undefined),
        kit.working(),
        kit.background(),
        rpc<BuffSessionMarks.State | undefined>(kit, home.directory, "buff.session-marks", "get").catch(
          () => undefined,
        ),
      ])
      const away = new Set(marks?.archived ?? [])
      const sides = new Set(marks?.sides ?? [])
      const archived = args.archived === true
      const listed = (x: ChatRow) =>
        !x.parentID && !sides.has(x.id) && (Boolean(x.time.archived) || away.has(x.id)) === archived
      const rows = (first.data ?? []).filter((x) => !loose || outside(x.projectID))
      let next = first.cursor?.next
      // #1219: архивные разбросаны по всем чатам: страница движка без них — ещё не конец архива.
      while (archived && next && rows.filter(listed).length < limit) {
        const more = await read(next)
        rows.push(...(more.data ?? []).filter((x) => !loose || outside(x.projectID)))
        next = more.data?.length ? more.cursor?.next : undefined
      }
      // #1241: закреплённые и чаты со своим значком видны сразу, как бы давно в них ни писали. Они идут
      // отдельно от страницы: по её датам клиент судит, какие чаты удалены.
      const whole = !archived && args.project === undefined && typeof args.cursor !== "string"
      const marked = whole ? await markedChats(kit, marks, new Set(rows.map((x) => x.id))) : []
      const all = [...rows, ...marked]
      // Кого ждут — разрешения или ответа, своего или сабагента. Спросить каталог — значит открыть
      // его целиком, с наблюдателями и всеми подключениями (#1080): сотня чатов облачной машины,
      // каждый в своей папке, держала открытой сотню каталогов. Ждёт человека только идущий ход,
      // поэтому спрашиваются каталоги работающих чатов страницы — остальные не трогаются.
      const known = await kit.projects().catch(() => [])
      const working = all.filter((x) => active.has(x.id))
      const directories = [...new Set(working.map((x) => x.projectID))].map((id) =>
        id === home.project ? home.directory : known.find((p) => p.id === id)?.canonical,
      )
      const waiting = await waitingChats(
        kit,
        [...directories.flatMap((d) => (d ? [d] : [])), ...foldersAtWork(all, active)],
        all,
      )
      const line = (x: ChatRow) => ({
        id: x.id,
        title: x.title ?? "",
        project: outside(x.projectID) ? null : x.projectID,
        created: x.time.created,
        updated: x.time.updated,
        running: active.has(x.id),
        ...(waiting.has(x.id) ? { waiting: true } : {}),
        ...heldOf(background, x.id, active.has(x.id)),
        ...unreadOf(x),
        ...BuffSessionMarks.markOf(marks, x.id),
        ...(x.fork?.sessionID ? { branchOf: x.fork.sessionID } : {}),
        ...importedOf(x.metadata),
        ...runOf(x.metadata),
      })
      return {
        chats: rows.filter(listed).map(line),
        ...(whole ? { marked: marked.filter(listed).map(line) } : {}),
        ...(next ? { cursor: next } : {}),
      }
    },
  }
}

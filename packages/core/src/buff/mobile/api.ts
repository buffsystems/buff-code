// Buff (#639): мобильный API машины — команды из конверта телефона поверх серверного API Buff Code
// (тот же сервер, что у окна и консоли; второй реализации логики нет). Телефон — владелец машины,
// но только в известных проектах: новая сессия — проект и модель лишь из списков службы,
// произвольный путь не открывается.
import { randomUUID } from "node:crypto"
import { mkdir, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { FSUtil } from "@opencode/util/fs-util"
import { pack, withoutHeld, type DeviceRecord, type Parcels, type Reply } from "@buff/mobile-protocol"
import { BuffSchedule } from "@opencode/schema/buff-schedule"
import { BuffBackground } from "@opencode/schema/buff-background"
import { BuffAttachment } from "@opencode/schema/buff-attachment"
import { isSizeRefusal } from "@opencode/schema/buff-turn-failure"
import { BuffChatPlugin } from "@opencode/schema/buff-chat-plugin"
import { BuffFolder } from "@opencode/schema/buff-folder"
import type { BuffGoal } from "@opencode/schema/buff-goal"
import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffLocale } from "../locale.js"
import { BuffModelPrefs } from "@opencode/schema/buff-model-prefs"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { BuffPermissionMode } from "@opencode/schema/buff-permission-mode"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { BuffSetup } from "@opencode/schema/buff-setup"
import { parcelGiven } from "./offers.js"
import { replyParcels } from "./reply-parcels.js"
import { inLanguage, phoneRefusal } from "./refusal.js"
import { explain, failedTurn } from "./failure.js"
import { type BackgroundWork, chatFolderName, chatsRoot, data, heldOf, isChatFolder, rpc, sessionOrigin, str, unreadOf, unviewedOf, type Kit, type Machine, type ProjectRow } from "./api-kit.js"
import { muteOps, type Mutes } from "./mutes.js"
import { chatPush, foldersAtWork, projectLine, projectPush, putAway, waitingChats, type ChatPush } from "./chat-row.js"
import { importedOf, machineOf, machineOps, runOf } from "./api-machine.js"
import { chatOps } from "./api-chats.js"
import { projectOps } from "./api-projects.js"
import { CLIP } from "./clip.js"
import type { History, PageQuery } from "./history.js"
import { admitted, fileAt, pathLine, withoutBytes, withPathFiles, withSmallPictures } from "./message-files.js"
import { handOver, insideFolder, insideHome, readPart, screenCopy, screenOfFile, storageOps, thumbnail } from "./api-storage.js"
import { cutBytes, cutFile, filePart, READ_PART } from "./file-parts.js"
import { FILE_ID, filesDoorOf, tokenOf, type FilesDoor } from "./files-door.js"
import { shownType } from "./picture-type.js"
import { memoryOps } from "./api-memory.js"
import { claudeOps } from "./api-claude.js"
import { importOps } from "./api-imports.js"
import { harnessOps } from "./api-harness.js"
import { mcpOps } from "./api-mcp.js"
import { pluginOps } from "./api-plugins.js"
import { assemble, base64Of, INLINE_MAX, putPart, sizeOf, Uploads, type Upload } from "./uploads.js"
import { SessionMediaFiles } from "../../session/media-files.js"

export { sessionOrigin } from "./api-kit.js"

/** Запрос к серверу Buff Code внутри процесса; 4xx приходит отказом (RefusalError). */
export type Call = (
  method: "GET" | "POST" | "DELETE" | "PATCH" | "PUT",
  path: string,
  options?: { query?: Record<string, string | number | undefined>; body?: unknown },
) => Promise<unknown>

type ProjectInfo = ProjectRow

interface SessionInfo {
  id: string
  parentID?: string
  projectID: string
  title?: string
  time: { created: number; updated: number; idle?: number; viewed?: number; archived?: number }
  unread?: number
  metadata?: Record<string, unknown>
  model?: { id: string; providerID: string; variant?: string }
  /** Отменённый ход (#969): чат возвращён к этому сообщению, пока человек не отправил новое. */
  revert?: { messageID?: string; files?: readonly unknown[] }
  agent?: string
  permissions?: BuffPermissionMode.Rule[]
  location?: { directory: string }
}

interface ModelInfo {
  id: string
  modelID: string
  providerID: string
  name: string
  limit?: { context?: number; assumed?: boolean }
  capabilities?: { input?: string[] }
  variants?: { id: string }[]
}

interface StoredUser {
  id: string
  type: string
  text?: string
  files?: { data: string; mime: string; name?: string; description?: string }[]
  metadata?: Record<string, unknown>
}

interface AgentInfo {
  id: string
  description?: string
  mode: "subagent" | "primary" | "all"
  hidden: boolean
}

/** Сколько ждать, пока сервер откроет каталог и плагины осядут (#739), и шаг переспроса. */
const SETTLE_MS = 5000
const SETTLE_STEP_MS = 250
/**
 * Сколько ждать названную модель или агента в каталоге, который ещё оседает: на занятой машине
 * плагины новой папки чата оседали дольше SETTLE_MS, и сообщение получало отказ «такой модели нет»
 * (#1080). Отказ — только когда названного нет и после этого срока.
 */
const NAMED_MS = 30_000

// Очередь сообщений (#811): отправленное во время работы агента ждёт конца хода; «сейчас» — в текущий ход.
// Не названный способ (#969): пока агент работает — в очередь, иначе — сразу, как шлёт окно. Из
// очереди простаивающей сессии сообщение ждало бы ход того, что уже ждёт (напоминания «Плана»).
const deliveryOf = (args: Record<string, unknown>, running: () => Promise<boolean>): Promise<"queue" | "steer"> => {
  if (args.delivery === "queue" || args.delivery === "steer") return Promise.resolve(args.delivery)
  if (args.delivery !== undefined) throw phoneRefusal("Unknown delivery mode")
  return running().then((busy) => (busy ? "queue" : "steer"))
}

interface InboxItem {
  id: string
  type: string
  delivery: string
  payload?: { text?: string; files?: unknown[] }
}

/** Клиент запроса (R14-01): веб-клиент называет себя `client: "web"` — по нему вход подключения
 *  вернётся на веб; приложение не называет себя никак и остаётся телефоном. */
function clientOf(args: Record<string, unknown>): { client?: "web"; zone?: string } {
  // Пояс клиента (#969): по нему автоматизация, созданная из этого запроса, читает время.
  const zone = typeof args.zone === "string" && BuffSchedule.knownZone(args.zone) ? { zone: args.zone } : {}
  return { ...(args.client === "web" ? { client: "web" as const } : {}), ...zone }
}

/** Сколько уровней помощников под чатом просматривается в поисках их вопросов (R24). */
const NESTED_MAX = 4

/**
 * Что пишет в разговор (#1198): в чате, который идёт за диалогом Claude Code, это отказ — диалог
 * продолжают в Claude Code. Ветка, название, перенос, архив — можно: они диалог не меняют.
 */
const WRITES_CHAT = new Set([
  "session.prompt",
  "session.queue.send",
  "session.retry",
  "session.undo",
  "session.redo",
  "session.compact",
  "commands.run",
])

/** Что меняет сессию (#969, R13-04): у помощника (сабагента) это отказ — его ведёт агент чата. */
const CHANGES_SESSION = new Set([
  "session.prompt",
  "session.retry",
  "session.undo",
  "session.redo",
  "session.fork",
  "session.compact",
  "session.rename",
  "session.mode",
  "session.agent",
  "session.model",
  "session.context",
  "session.queue.cancel",
  "session.queue.send",
  "session.connection",
  "commands.run",
  // R14-07: помощник — часть своего чата: его не переносят, не архивируют, не закрепляют и не
  // удаляют отдельно. Ответ на его вопрос, форму или разрешение — можно: его ход ждёт человека.
  "session.move",
  "session.archive",
  "session.pin",
  "session.icon",
  "session.remove",
])

export interface MobileApi {
  run(record: DeviceRecord, op: string, args: unknown): Promise<Reply>
  /** Что телефону знать о сессии сейчас: последние сообщения, идёт ли ход, чего ждёт агент. */
  state(session: string): Promise<SessionState>
  /** Строка чата для списков телефона (#1144); `withProject` — с его проектом (новый или перенесённый чат). */
  chat(session: string, withProject: boolean): Promise<ChatPush>
  /** Изменившийся проект для списков телефона (#1235); null — сказать не о чем. */
  project(id: string): Promise<ChatPush | null>
  /**
   * Новый чат под именем, которое дал бэкенд (#1092): сообщение ждало, пока облачная машина
   * просыпалась, и пришло от службы облачных машин, а не от клиента. Повтор той же доставки
   * ничего не создаёт и не отправляет второй раз.
   */
  deliver(record: DeviceRecord, id: string, args: Record<string, unknown>): Promise<{ session: { id: string }; existed: boolean }>
}

/** Терминал каталога сессии на телефоне: вывод уходит пушем, ввод и размер — командами. */
export interface Terminals {
  open(device: string, session: string, directory: string): Promise<{ pty: string }>
  input(device: string, session: string, text: string): Promise<void>
  resize(device: string, session: string, rows: number, cols: number): Promise<void>
  close(device: string, session: string): void
}

/** Подписки телефонов на сессии: события сессии уходят им снимком состояния. */
export interface Watches {
  /** `patch` — телефон принимает разницу, а не сообщения целиком (#1296). */
  watch(device: string, session: string, patch?: boolean): void
  /** Состояние, которое уходит ответом на watch; ответ телефону, принимающему разницу, — с номером. */
  answered(device: string, session: string, state: SessionState): { rev: number } | undefined
  unwatch(device: string, session: string): void
}

export interface SessionState {
  session: string
  running: boolean
  /** Ход закончен, а фоновая работа чата ещё идёт (#1215): он продолжит сам. */
  background?: true
  /** Идущие фоновые задачи чата (#1226). */
  backgroundTasks?: readonly BuffBackground.Task[]
  /**
   * Конец последнего хода, которого ещё не видели (#1233): клиент, у которого чат на экране,
   * возвращает его в `session.view`. Нет — всё просмотрено.
   */
  unviewed?: number
  messages: unknown[]
  permissions: unknown[]
  forms: unknown[]
  setup?: boolean
  /** Живые проверки плагинов чатов, которых ждёт идущий вызов (#984). */
  pluginTests?: unknown[]
  // Цель сессии (#711): плашка цели на телефоне, как в окне; null — цели нет.
  goal: unknown
  // Родитель сессии (#753): у сабагента — id родительской, телефон открывает её только для чтения.
  parent: string | null
  /** Сообщение, к которому чат возвращён отменой хода; с него и дальше — уйдёт со следующим запросом. */
  reverted?: string
  /** Сколько файлов откат вернул к прежнему виду (#1159): полоса «Вернуть как было». */
  revertedFiles?: number
  title: string
  // Режим разрешений сессии (#760), как его показывает окно; custom — правила писал кто-то другой.
  mode: BuffPermissionMode.Mode | "custom"
  plan: boolean
  // Субагенты сессии (#762): дочерние сессии и какие из них работают.
  subagents: { id: string; title: string; agent?: string; running: boolean }[]
  // Очередь сообщений (#811): что пользователь отправил во время работы агента и что ждёт конца хода.
  queued: { id: string; text: string; files: number }[]
  // Отправленное в текущий ход (#1297), пока агент его не прочитал: в истории оно появится на
  // границе шага, с тем же id.
  sending: { id: string; text: string; files: number }[]
  /** Длинный чат (#1145): перед сменой режима, начатой человеком, телефон и веб предупреждают. */
  longChat?: true
  /**
   * Чат идёт за диалогом Claude Code (#1198): здесь его смотрят, продолжают — в Claude Code, а
   * здесь — веткой или новым чатом. `running` такого чата — работает ли Claude Code над диалогом.
   */
  follows?: "claude-code"
}

// Вывод инструмента бывает мегабайтами, а на телефоне он свёрнут: в ленте он идёт началом и помечен
// (#903) — открыв карточку, телефон спрашивает сообщение целиком (session.message). Всё, что
// написано, чтобы его читали, — ответ модели, её размышления, сообщение человека, изменения —
// идёт целиком при любой длине (#937): обрезанный текст — потолок, а потолки запрещены.
const clip = (value: unknown): unknown => {
  if (typeof value === "string") return value.length > CLIP ? `${value.slice(0, CLIP)}…` : value
  if (Array.isArray(value)) return value.map(clip)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clip(v)]))
  return value
}

const isTool = (part: unknown): boolean => (part as { type?: unknown } | null)?.type === "tool"

/** Сообщение для ленты: вывод его инструментов — началом и с пометкой, файлы — без байтов, остальное как есть. */
const clipMessage = (message: unknown): unknown => clipContent(withPathFiles(withoutBytes(message)))

const clipContent = (message: unknown): unknown => {
  const content = (message as { content?: unknown } | null)?.content
  if (!Array.isArray(content)) return message
  const parts = content.map((part) => {
    if (!isTool(part)) return part
    const cut = clip(part)
    return JSON.stringify(cut) === JSON.stringify(part) ? part : { ...(cut as object), clipped: true }
  })
  const clipped = parts.some((part, i) => part !== content[i])
  return { ...(message as object), content: parts, ...(clipped ? { clipped: true } : {}) }
}

// Страница сообщений как её отдаёт сервер: списком или в `data`; `each` — что сделать с сообщением.
const mapPage = (page: unknown, each: (message: unknown) => unknown): unknown =>
  Array.isArray(page)
    ? page.map(each)
    : Array.isArray(data<unknown[]>(page))
      ? { ...(page as object), data: data<unknown[]>(page)!.map(each) }
      : page
const pageMessages = (page: unknown): unknown[] => (Array.isArray(page) ? page : (data<unknown[]>(page) ?? []))

/** RPC Buff, которые телефон зовёт как окно: git, побочная беседа, доверие проекта. */
const RPC: Record<string, readonly string[]> = {
  "buff.git": ["state", "branches", "switch", "commit", "push", "message", "log"],
  "buff.side": ["list", "open"],
  "buff.custom": ["list", "review", "trust"],
  "buff.hook": ["list", "review", "trust"],
  // Автоматизации и сценарии (#654) — как в окне.
  "buff.automation": ["list", "save", "remove", "pause", "run", "stop", "runs", "removeRun"],
  "buff.workflow": ["list", "read", "saveMeta", "remove", "start", "runs", "run", "stop", "resume", "answer"],
  // Цель сессии (#711): плашка на телефоне ставит на паузу, продолжает, сбрасывает.
  "buff.goal": ["get", "pause", "resume", "clear"],
  // Режим «Настройка» (#765): новая сессия режима с телефона.
  "buff.setup": ["open"],
  // Откат к сообщению (#1159): что он вернёт — как в окне, до вопроса человеку.
  "buff.turn": ["preview"],
}

/** Текст ли файл для телефона: по типу; документы офиса (zip, в типе «xml») и PDF — байтами. */
export const BuffMobileText = {
  isText(mime: string, part: Uint8Array): boolean {
    if (/officedocument|opendocument|pdf|zip|msword|ms-excel|ms-powerpoint|^image\/|^audio\/|^video\//.test(mime))
      return false
    if (/^text\/|json|xml|javascript|typescript|yaml|toml/.test(mime)) return true
    return !part.includes(0)
  },
}

/** С какого размера ответ команды уходит в шлюз файлов, а не по каналу (#1080): одна часть канала. */
const LARGE_REPLY = 48 * 1024
/**
 * С какого размера ответ идёт спаренному телефону посылками (#1210). Посылка стоит трёх запросов HTTP:
 * по замерам ответ меньше этого быстрее отдать по каналу, а больше — канал встаёт вместе с живым чатом.
 */
const LARGE_SEALED_REPLY = 192 * 1024
/** То же для канала, который сжимает (#1296): сжатый ответ меньше этого идёт по каналу. */
const LARGE_PACKED_REPLY = 96 * 1024

/** Чаты, которые идут за диалогами Claude Code (#1198), — как их знает служба слежения. */
export interface ClaudeChats {
  /** Идёт ли чат за диалогом, работает ли над ним Claude Code и ждёт ли человека; `undefined` — обычный чат. */
  follows(session: string): Promise<{ busy: boolean; waiting?: true } | undefined>
  /** Чаты, чей диалог в Claude Code не закончил ход: идёт сам или ждёт ответа человека (#1232). */
  working(): Promise<ReadonlyMap<string, "busy" | "waiting">>
}

/** Имя чата, как его даёт движок: по нему повтор команды узнаёт уже созданный чат (#1218). */
const CHAT_NAME = /^ses_[0-9A-Za-z]{26}$/
/** Сколько держать файл сообщения после последней его части. */
const FILE_KEPT_MS = 30_000
/** Сообщений на странице — не больше, чем отдаёт и сам сервер. */
const PAGE_MOST = 200
const firstMessage = (chat: string) => chat.replace(/^ses_/, "msg_")

export function mobileApi(
  call: Call,
  watches?: Watches,
  extra?: {
    terminals?: Terminals
    /** Отметки видимости моделей, присланные окном (#743); без них — правило по умолчанию. */
    modelPrefs?: () => Promise<readonly BuffModelPrefs.Choice[]>
    /** Что машина знает о себе (#969); без этого — по окружению процесса. */
    machine?: Machine
    /** Дверь файлов облачной машины (#1080); без этого — по окружению процесса. */
    door?: FilesDoor
    /** Посылки через файловый шлюз (#1212): части файлов сопряжённого компьютера мимо канала. */
    parcels?: Parcels
    /** Папка файлов с телефона, которые больше вложения сообщения (#1303); без неё такой файл — отказ. */
    uploads?: string
    /** Уведомления, выключенные на телефонах (#1243); без этого команд `notices.*` нет. */
    mutes?: Mutes
    /** Сообщения с тем, что модель пишет прямо сейчас (#969): хранилище держит часть целиком, по окончании. */
    writing?: (messages: unknown[]) => unknown[]
    /** Сколько ждать названную модель или агента в оседающем каталоге; без этого — NAMED_MS. */
    namedMs?: number
    /** Чаты, которые идут за диалогами Claude Code (#1198); без этого таких чатов нет. */
    claudeChats?: ClaudeChats
    /** Переписка прямо из базы (#1296), без байтов файлов; без этого — через сервер, целиком. */
    history?: History
  },
): MobileApi {
  const machine = extra?.machine ?? machineOf(process.env, process.env.OPENCODE_TEST_HOME ?? os.homedir())
  const door = extra && "door" in extra ? extra.door : extra?.machine ? undefined : filesDoorOf(process.env)
  const parcels = extra?.parcels
  // Дом машины как проект движка: спрашивается один раз, неудача не запоминается.
  let homeProject: Promise<{ project: string; directory: string }> | undefined
  const home = () => {
    homeProject ??= call("GET", "/api/location", { query: { "location[directory]": machine.home } }).then((r) => ({
      project: (r as { project: { id: string } }).project.id,
      directory: machine.home,
    }))
    homeProject.catch(() => (homeProject = undefined))
    return homeProject
  }
  // Где идёт то, что названо проектом; без проекта — в доме машины (#969: чат вне проектов).
  const place = async (args: Record<string, unknown>): Promise<{ id: string; canonical: string }> => {
    if (typeof args.project === "string" && args.project.trim()) return project(args.project.trim())
    const at = await home()
    return { id: at.project, canonical: at.directory }
  }
  // #1049: чат вне проектов облачной машины — в своей новой папке, не во всём доме: его «Файлы» —
  // эта папка, а правила машины (`external_directory` — нельзя) держат файловые инструменты агента в ней.
  const looseChat = async (): Promise<{ id: string; canonical: string }> => {
    if (!machine.cloud) return place({})
    const directory = path.join(chatsRoot(machine), chatFolderName(new Date()))
    await mkdir(directory, { recursive: true })
    const r = (await call("GET", "/api/location", { query: { "location[directory]": directory } })) as {
      project: { id: string }
    }
    return { id: r.project.id, canonical: directory }
  }
  const projects = async () =>
    // /api/project отвечает массивом, без обёртки data.
    ((await call("GET", "/api/project")) as ProjectInfo[]).slice().sort((a, b) => b.time.updated - a.time.updated)
  const project = async (id: string) => {
    const p = (await projects()).find((x) => x.id === id)
    if (!p) throw phoneRefusal("No such project on this machine")
    return p
  }
  const sessionPage = (projectID: string, limit: number, cursor?: string) =>
    call("GET", "/api/session", {
      query: { project: projectID, limit, order: "desc", ...(cursor ? { cursor } : {}) },
    }) as Promise<{ data: SessionInfo[]; cursor?: { next?: string } }>
  const listed = (x: SessionInfo) => !x.parentID && !x.time.archived
  // Чаты в работе: ход ведёт движок — или Claude Code ведёт диалог, за которым чат идёт (#1198).
  const working = async () => {
    const [own, claude] = await Promise.all([
      call("GET", "/api/session/active").then(
        (r) => Object.keys(data<Record<string, unknown>>(r) ?? {}),
        () => [] as string[],
      ),
      extra?.claudeChats?.working().catch(() => undefined),
    ])
    return new Set([...own, ...(claude?.keys() ?? [])])
  }
  // Чаты, чей диалог ждёт ответа человека в самом Claude Code (#1232).
  const waitingInClaude = async () => {
    const claude = await extra?.claudeChats?.working().catch(() => undefined)
    return [...(claude ?? [])].flatMap(([chat, state]) => (state === "waiting" ? [chat] : []))
  }
  // Чаты, чья фоновая работа ещё идёт (#1215); не сказала — отметки нет, список показывается и без неё.
  const background = async (): Promise<BackgroundWork> =>
    home()
      .then((at) =>
        rpc<{ sessions: string[]; tasks?: BuffBackground.Task[] }>(kit, at.directory, BuffBackground.Rpc.id, "waiting"),
      )
      .then(
        (got) => new Map((got?.sessions ?? []).map((id) => [id, (got?.tasks ?? []).filter((x) => x.sessionID === id)])),
        () => new Map(),
      )
  // Сессии проекта, как их показывает окно: без дочерних (сабагенты) и архивных; где начаты,
  // идут ли сейчас и ждут ли человека — разрешения или ответа, своего или сабагента (#922).
  const sessionsOf = async (p: { id: string; canonical: string }, limit: number, cursor?: string) => {
    const [page, active, held, marks] = await Promise.all([
      sessionPage(p.id, limit, cursor),
      working(),
      background(),
      rpc<BuffSessionMarks.State | undefined>(kit, p.canonical, "buff.session-marks", "get").catch(() => undefined),
    ])
    const away = putAway(marks)
    const waiting = await waitingChats(kit, [p.canonical, ...foldersAtWork(page.data, active)], page.data)
    return {
      sessions: page.data.filter((x) => listed(x) && !away.has(x.id)).map((x) => ({
        id: x.id,
        title: x.title ?? "",
        created: x.time.created,
        updated: x.time.updated,
        origin: sessionOrigin(x.metadata?.origin),
        ...importedOf(x.metadata),
        ...runOf(x.metadata),
        running: active.has(x.id),
        ...(waiting.has(x.id) ? { waiting: true } : {}),
        ...heldOf(held, x.id, active.has(x.id)),
        ...unreadOf(x),
        ...BuffSessionMarks.markOf(marks, x.id),
        // Режим «Настройка» (#765): сессии режима — своей группой на телефоне.
        ...(x.agent ? { agent: x.agent } : {}),
      })),
      ...(page.cursor?.next ? { cursor: page.cursor.next } : {}),
    }
  }
  // Первый запрос к каталогу, который сервер ещё не открывал, застаёт снимок до того, как плагины
  // осели: моделей (и агентов) «нет», хотя у окна они есть (#739). Окно ждёт событие, телефон
  // спрашивает один раз — поэтому пустой список переспрашивается, пока не осядет, до SETTLE_MS.
  const settled = async <T>(read: () => Promise<T[]>): Promise<T[]> => {
    const until = Date.now() + SETTLE_MS
    for (;;) {
      const list = await read()
      if (list.length || Date.now() >= until) return list
      await new Promise((r) => setTimeout(r, SETTLE_STEP_MS))
    }
  }
  // Названное в сообщении (модель, агент) может прийти позже первого непустого снимка: плагины оседают
  // по одному. Его ждём, переспрашивая каталог, до NAMED_MS.
  const awaited = async <T>(read: () => Promise<T[]>, is: (item: T) => boolean): Promise<T | undefined> => {
    const until = Date.now() + (extra?.namedMs ?? NAMED_MS)
    for (;;) {
      const found = (await read()).find(is)
      if (found || Date.now() >= until) return found
      await new Promise((r) => setTimeout(r, SETTLE_STEP_MS))
    }
  }
  // Модели — как в композере окна (#743, #1143): по отметкам человека; без них — названные им и короткие
  // списки; `current` — модель последнего чата, она остаётся в списке.
  const allModels = (directory: string) =>
    settled(
      async () =>
        data<ModelInfo[]>(await call("GET", "/api/model", { query: { "location[directory]": directory } })) ?? [],
    )
  const models = async (directory: string, current?: { providerID: string; modelID: string }) => {
    const all = await allModels(directory)
    const choices = (await extra?.modelPrefs?.().catch(() => [])) ?? []
    // The window's choices name the catalogue id (`id`), not the API model (`modelID`): the
    // «fast» variant of a model shares its API id and must be told apart.
    return BuffModelPrefs.filter(
      all.map((m) => ({ providerID: m.providerID, modelID: m.id, model: m })),
      choices,
      current,
    ).map((c) => c.model)
  }
  const modelKey = (m: { providerID: string; modelID?: string; id: string }) => `${m.providerID}/${m.modelID ?? m.id}`
  // Режим размышлений (#759) — вариант модели, как в окне; default и неизвестный — без варианта.
  /** Окно контекста из аргумента телефона (#835): целое число токенов > 0 — лимит; иное — всё окно (null). */
  function contextLimit(value: unknown): { context: number } | null {
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : 0
    return Number.isInteger(n) && n > 0 ? { context: n } : null
  }

  const variantOf = (m: ModelInfo | undefined, wanted: unknown) =>
    typeof wanted === "string" && wanted !== "default" && m?.variants?.some((v) => v.id === wanted) ? wanted : undefined
  // Все агенты движка: из них — и выбираемые, и режимы работы машины.
  const allAgents = (directory: string) =>
    settled(
      async () =>
        data<AgentInfo[]>(await call("GET", "/api/agent", { query: { "location[directory]": directory } })) ?? [],
    )
  // Агенты, которых человек выбирает сам: без сабагентов и скрытых; plan — это отметка «План».
  const pickable = (all: AgentInfo[]) => all.filter((a) => a.mode !== "subagent" && !a.hidden && a.id !== "plan")
  const agents = async (directory: string) => pickable(await allAgents(directory))
  // Режимы работы машины (#1074): «Работа» всегда; «План» — пока у движка есть агент plan;
  // «Самонастройка» — пока есть агент setup (его добавляет плагин настройки, buff/setup.ts).
  const worksOf = (all: AgentInfo[]) => [
    "work" as const,
    ...(all.some((a) => a.id === "plan") ? ["plan" as const] : []),
    ...(all.some((a) => a.id === BuffSetup.AGENT) ? ["setup" as const] : []),
  ]
  // Последняя сессия проекта (как в списке: не сабагент, не архив) — с неё новая сессия продолжает
  // модель и агента (#706).
  const lastSession = async (projectID: string) =>
    data<SessionInfo[]>(
      await call("GET", "/api/session", { query: { project: projectID, limit: 20, order: "desc" } }),
    ).find((x) => !x.parentID && !x.time.archived)

  // Последний чат там, где начнётся новый (#1049, #1051). Чат вне проектов облачной машины идёт в
  // своей папке — у движка это отдельный проект, поэтому «последний» ищется среди всех таких чатов
  // и чатов дома, а не в одном доме: иначе новый чат вечно брал бы модель давнего домашнего.
  const lastWhere = async (args: Record<string, unknown>, p: { id: string }) => {
    const named = typeof args.project === "string" && args.project.trim()
    if (!machine.cloud || named) return lastSession(p.id)
    const [at, known] = await Promise.all([home(), projects().catch(() => [])])
    const loose = new Set([at.project, ...known.filter((x) => isChatFolder(machine, x.canonical)).map((x) => x.id)])
    return data<SessionInfo[]>(await call("GET", "/api/session", { query: { limit: 50, order: "desc" } })).find(
      (x) => !x.parentID && !x.time.archived && loose.has(x.projectID),
    )
  }

  const goalOf = async (session: string): Promise<unknown> => {
    const where = await directoryOf(session).catch(() => undefined)
    if (!where) return null
    const reply = (await call("POST", "/api/rpc/buff.goal/get", {
      query: { "location[directory]": where },
      body: { input: { session } },
    }).catch(() => undefined)) as { output?: { goal?: BuffGoal.Goal } } | undefined
    const goal = reply?.output?.goal
    if (!goal?.cause) return goal ?? null
    // Цель на паузе после упавшего хода (#929): причина — словами на обоих языках.
    const known = await providerNames(where).catch(() => new Map<string, string>())
    return { ...goal, failure: explain(goal.cause, known.get(goal.cause.providerID)) }
  }

  // Длинный ли чат (#1145) — по расходу последнего ответа и порогу из настроек каталога чата.
  const longChatOf = async (messages: unknown[], directory: string | undefined) => {
    const answered = messages.find(
      (message): message is { tokens?: Parameters<typeof BuffLongChat.contextTokens>[0] } =>
        (message as { type?: unknown } | null)?.type === "assistant" &&
        (message as { tokens?: unknown }).tokens !== undefined,
    )
    const tokens = BuffLongChat.contextTokens(answered?.tokens)
    if (!directory || tokens === 0) return false
    const entries = await call("GET", "/api/config", { query: { "location[directory]": directory } })
      .then((r) => data<{ type?: string; info?: { experimental?: Record<string, unknown> } }[]>(r) ?? [])
      .catch(() => [])
    const sections = entries.flatMap((entry) => (entry.type === "document" ? [entry.info?.experimental] : []))
    return BuffLongChat.long(tokens, BuffLongChat.settings(sections as Parameters<typeof BuffLongChat.settings>[0]))
  }

  const ownerOf = (args: Record<string, unknown>) =>
    (typeof args.owner === "string" && args.owner) || str(args, "session")

  const state = async (session: string): Promise<SessionState> => {
    // Раньше сообщений (#1297): прочитанное агентом между двумя чтениями видно тогда в обоих, а не
    // ни в одном; клиент узнаёт его по id.
    const inbox = await call("GET", `/api/session/${session}/inbox`)
      .then((r) => {
        const items = Array.isArray(r) ? r : data<unknown>(r)
        return Array.isArray(items) ? (items as InboxItem[]) : []
      })
      .catch(() => [] as InboxItem[])
    const waiting = (delivery: "queue" | "steer") =>
      inbox
        .filter((item) => item.type === "user" && item.delivery === delivery)
        .map((item) => ({ id: item.id, text: item.payload?.text ?? "", files: item.payload?.files?.length ?? 0 }))
    const [messages, active, held, permissions, forms, goal, info] = await Promise.all([
      pageOf(session, { limit: 6, order: "desc" }),
      call("GET", "/api/session/active").then(
        (r) => Object.keys(data<Record<string, unknown>>(r) ?? {}),
        () => [] as string[],
      ),
      background(),
      call("GET", `/api/session/${session}/permission`).catch(() => ({ data: [] })),
      // Формы сессии и общие формы MCP-серверов (#765): у общих владелец «global», ответ уходит ему.
      Promise.all([
        call("GET", `/api/session/${session}/form`).catch(() => ({ data: [] })),
        call("GET", "/api/form").catch(() => ({ data: [] })),
      ]).then(([own, all]) => {
        const list = (r: unknown): { sessionID?: string }[] => {
          const got = Array.isArray(r) ? r : data<unknown>(r)
          return Array.isArray(got) ? (got as { sessionID?: string }[]) : []
        }
        return [...list(own), ...list(all).filter((form) => form.sessionID === "global")]
      }),
      goalOf(session),
      // Чья это сессия (#753): у сабагента есть родитель — телефон открывает её только для чтения.
      call("GET", `/api/session/${session}`)
        .then((r) => data<SessionInfo>(r))
        .catch(() => undefined),
    ])
    // Субагенты сессии (#762) — её дочерние сессии, и какие из них работают (фоновые тоже).
    const children = await call("GET", "/api/session", {
      query: { ...(info?.projectID ? { project: info.projectID } : {}), parentID: session, limit: 50, order: "desc" },
    })
      .then((r) => data<SessionInfo[]>(r) ?? [])
      .catch(() => [] as SessionInfo[])
    const list = (r: unknown): unknown[] => {
      const got = Array.isArray(r) ? r : data<unknown>(r)
      return Array.isArray(got) ? got : []
    }
    // Ход помощника, спросившего человека, стоит до ответа (R23-01): его вопросы и запросы
    // разрешения видны и в чате, который его запустил, — с именем помощника; ответ идёт ему.
    // Помощник помощника (R24; движок позволяет его, если поднят experimental.subagent_depth)
    // стоит так же — его вопросы видны в верхнем чате, а его ветка помечена ждущей.
    const own = (of: string, list: SessionInfo[]) =>
      // Только свои помощники: не сама сессия и не чужие дети, если список их вернул.
      list.filter((c) => c.id !== of && (c.parentID === undefined || c.parentID === of))
    const asksUnder = async (
      kids: SessionInfo[],
      depth: number,
    ): Promise<{ id: string; permissions: unknown[]; forms: unknown[] }[]> =>
      Promise.all(
        kids
          .filter((c) => active.includes(c.id))
          .map(async (c) => {
            const helper = { id: c.id, title: c.title ?? "" }
            const [asks, questions, deeper] = await Promise.all([
              call("GET", `/api/session/${c.id}/permission`).catch(() => ({ data: [] })),
              call("GET", `/api/session/${c.id}/form`).catch(() => ({ data: [] })),
              depth > 1
                ? call("GET", "/api/session", {
                    query: { ...(info?.projectID ? { project: info.projectID } : {}), parentID: c.id, limit: 50, order: "desc" },
                  })
                    .then((r) => asksUnder(own(c.id, data<SessionInfo[]>(r) ?? []), depth - 1))
                    .catch(() => [])
                : Promise.resolve([]),
            ])
            const mark = (item: unknown) => ({ ...(item as object), helper })
            return {
              id: c.id,
              permissions: [...list(asks).map(mark), ...deeper.flatMap((d) => d.permissions)],
              forms: [...list(questions).map(mark), ...deeper.flatMap((d) => d.forms)],
            }
          }),
      )
    const asking = await asksUnder(own(session, children), NESTED_MAX)
    const waits = new Set(asking.filter((a) => a.permissions.length || a.forms.length).map((a) => a.id))
    const subagents = children.map((c) => ({
      id: c.id,
      title: c.title ?? "",
      ...(c.agent ? { agent: c.agent } : {}),
      running: active.includes(c.id),
      ...(waits.has(c.id) ? { waiting: true } : {}),
    }))
    const plan = info?.agent === "plan"
    // Идущие проверки плагинов — только у работающего чата: вызов инструмента ждёт клиента.
    // Плагины и их проверки живут в каталоге чата.
    const pluginTests = active.includes(session)
      ? await directoryOf(session)
          .then((directory) =>
            call("POST", "/api/rpc/buff.chat-plugin/tests", {
              query: { "location[directory]": directory },
              body: { input: { session } },
            }),
          )
          .then(
            (r) => (r as { output?: { tests?: unknown[] } } | undefined)?.output?.tests ?? [],
            () => [] as unknown[],
          )
      : []
    const followed = await extra?.claudeChats?.follows(session).catch(() => undefined)
    const running = active.includes(session) || followed?.busy === true
    return {
      session,
      running,
      // #1232: диалог ждёт ответа в самом Claude Code — здесь отвечать нечего, только сказать об этом.
      ...(followed?.waiting ? { waiting: true as const } : {}),
      ...(!running && held.has(session) ? { background: true as const } : {}),
      ...(held.get(session)?.length ? { backgroundTasks: held.get(session)! } : {}),
      ...unviewedOf(info),
      ...(followed ? { follows: "claude-code" as const } : {}),
      messages: (await phonePage(session, extra?.writing?.(list(messages)) ?? list(messages))) as unknown[],
      permissions: [...list(permissions), ...asking.flatMap((a) => a.permissions)],
      forms: [...list(forms), ...asking.flatMap((a) => a.forms)],
      // Режим «Настройка» (#765): сессия режима — по агенту.
      setup: info?.agent === "setup",
      ...((await longChatOf(list(messages), info?.location?.directory)) ? { longChat: true as const } : {}),
      // Живая проверка плагина чатов (#984): что этому клиенту нарисовать и о чём ответить.
      ...(pluginTests.length ? { pluginTests } : {}),
      goal,
      parent: info?.parentID ?? null,
      // Отмена хода ждёт следующего запроса: до него сообщения с этого и дальше ещё лежат в чате,
      // а клиент их уже не показывает; с запросом они удаляются (#969).
      ...(info?.revert?.messageID
        ? { reverted: info.revert.messageID, revertedFiles: info.revert.files?.length ?? 0 }
        : {}),
      title: info?.title ?? "",
      mode: BuffPermissionMode.modeOf(info?.permissions, plan) ?? "custom",
      plan,
      subagents,
      queued: waiting("queue"),
      sending: waiting("steer"),
    }
  }

  // Файлы с телефона (#652): приходят чанками (как у установок) и уходят в промпт сессии целиком.
  // Повтор может идти частями другого размера (#1296: посылками — крупными, через ретранслятор —
  // мелкими), поэтому части копятся порознь, по их числу; годится набор, собравшийся целиком.
  const uploads = new Uploads()
  // Целиком загруженный файл, один раз: что не догрузилось — отказ.
  const uploaded = (id: unknown) => {
    const u = uploads.take(String(id ?? ""))
    if (!u) throw phoneRefusal("The file did not upload completely — attach it again")
    return u
  }
  // Файл из шлюза файлов (#1080): воркер кладёт его в папку вложений тома, отсюда он уходит в
  // сообщение так же, как загруженный частями, и из папки убирается.
  const fromGateway = async (args: Record<string, unknown>, ref: { file_id?: unknown; name?: unknown; mime?: unknown }) => {
    const id = String(ref.file_id)
    if (!door || !FILE_ID.test(id)) throw phoneRefusal("The file did not upload completely — attach it again")
    const folder = path.join(door.uploads, id)
    try {
      await door.take(tokenOf(args), id, path.join(folder, "file"), machine.limits.uploadMaxBytes)
      const mime = typeof ref.mime === "string" && ref.mime ? ref.mime : "application/octet-stream"
      const bytes = await readFile(path.join(folder, "file"))
      return { uri: `data:${mime};base64,${bytes.toString("base64")}`, name: typeof ref.name === "string" ? ref.name : "file" }
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
  // #1146: the phone names the mark that stands for a file in the text («[Картинка 1]»); the file gets it
  // as its mention, at the mark's place in the text as sent. A mark the text lost goes nowhere.
  const mentionOf = (text: string, mark: unknown) => {
    if (typeof mark !== "string" || !mark) return {}
    const start = text.indexOf(mark)
    return start < 0 ? {} : { mention: { start, end: start + mark.length, text: mark } }
  }
  /** Файл больше вложения сообщения (#1303) — на диск компьютера: модель получит путь к нему. */
  const onDisk = async (u: Upload, size: number, mark: unknown) => {
    const target = path.join(extra!.uploads!, randomUUID(), SessionMediaFiles.safeName(u.name))
    await assemble(u, target)
    return { name: u.name, mime: u.mime, path: target, size, ...(typeof mark === "string" && mark ? { mark } : {}) }
  }
  /** Сообщение с его файлами: содержимым и, что больше вложения, путями — словами для модели и в метаданных. */
  const messageBody = async (args: Record<string, unknown>, text: string) => {
    const { files, attachments } = await filesOf(args, text)
    return {
      text: [...(text || !attachments.length ? [text] : []), ...attachments.map(pathLine)].join("\n"),
      files,
      metadata: attachments.length ? { displayText: text, attachments } : {},
    }
  }
  const filesOf = async (args: Record<string, unknown>, text: string) => {
    const refs = Array.isArray(args.attachments)
      ? (args.attachments as { upload_id?: unknown; file_id?: unknown; name?: unknown; mime?: unknown; mark?: unknown }[])
      : []
    const files: { uri: string; name: string; mention?: { start: number; end: number; text: string } }[] = []
    const attachments: Awaited<ReturnType<typeof onDisk>>[] = []
    for (const r of refs) {
      if (r.file_id !== undefined) {
        files.push({ ...(await fromGateway(args, r)), ...mentionOf(text, r.mark) })
        continue
      }
      const u = uploaded(r.upload_id)
      const size = await sizeOf(u)
      if (extra?.uploads && size > INLINE_MAX) {
        attachments.push(await onDisk(u, size, r.mark))
        continue
      }
      // The prompt endpoint takes a file as a URI (PromptInput.FileAttachment, #676): inline — a data URL.
      files.push({ uri: `data:${u.mime};base64,${base64Of(u)}`, name: u.name, ...mentionOf(text, r.mark) })
    }
    return { files, attachments }
  }

  const directoryOf = async (session: string) =>
    data<{ location: { directory: string } }>(await call("GET", `/api/session/${session}`)).location.directory

  const pageOf = (session: string, query: PageQuery): Promise<unknown> =>
    extra?.history?.page(session, query) ?? call("GET", `/api/session/${session}/message`, { query: { ...query } })
  const messageOf = async (args: Record<string, unknown>) => {
    const [session, id] = [str(args, "session"), str(args, "message")]
    return extra?.history?.message(session, id) ?? data<unknown>(await call("GET", `/api/session/${session}/message/${id}`))
  }
  // Файл сообщения уходит частями (#1296): пока его качают, он под рукой, а не поднимается со всем
  // сообщением на каждую часть.
  let reading: { key: string; file: Promise<ReturnType<typeof fileAt>>; drop: ReturnType<typeof setTimeout> } | undefined
  const fileOf = (args: Record<string, unknown>) => {
    const key = [str(args, "session"), str(args, "message"), Number(args.index)].join(" ")
    const file = reading?.key === key ? reading.file : messageOf(args).then((message) => fileAt(message, args.index))
    if (reading) clearTimeout(reading.drop)
    const drop = setTimeout(() => (reading = undefined), FILE_KEPT_MS)
    drop.unref?.()
    reading = { key, file, drop }
    file.catch(() => reading?.file === file && (reading = undefined))
    return file
  }

  // Имена провайдеров для людей (#929) — по каталогу, один раз: отказ хода называет провайдера так,
  // как его видит окно. Не прочиталось — назовём по id и спросим в следующий раз.
  const names = new Map<string, Promise<Map<string, string>>>()
  const providerNames = (directory: string) => {
    const known = names.get(directory)
    if (known) return known
    const read = call("GET", "/api/provider", { query: { "location[directory]": directory } }).then((r) => {
      const list = data<{ id: string; name?: string }[]>(r) ?? []
      return new Map(list.flatMap((p) => (p.name ? [[p.id, p.name] as const] : [])))
    })
    names.set(directory, read)
    read.catch(() => names.delete(directory))
    return read
  }
  // Отказ хода на обоих языках (#929) — из необрезанной ошибки, рядом с обрезанным сообщением.
  const explainer = async (session: string, messages: readonly unknown[]) => {
    const known = messages.some((m) => failedTurn(m))
      ? await directoryOf(session)
          .then(providerNames)
          .catch(() => new Map<string, string>())
      : new Map<string, string>()
    return (message: unknown, shown: unknown = message): unknown => {
      const failed = failedTurn(message)
      if (!failed) return shown
      const failure = explain(failed, known.get(failed.providerID))
      // #1034: телефон строит карточку с файлами по `error.attachments` — у отказа по размеру её нет
      // (и у записанного до этой правки тоже).
      const error = (shown as { error?: { attachments?: unknown } }).error
      if (!error?.attachments || !isSizeRefusal(failed.error)) return { ...(shown as object), failure }
      const { attachments: _attachments, ...plain } = error
      return { ...(shown as object), error: plain, failure }
    }
  }
  /** Страница сообщений для телефона: вывод инструментов — началом, отказы хода объяснены. */
  const phonePage = async (session: string, page: unknown) => {
    const explained = await explainer(session, pageMessages(page))
    return mapPage(page, (message) => explained(message, clipMessage(message)))
  }

  // Файлы, которые бэкенд хранил, пока машина спала (#1092): уходят в сообщение как загрузки телефона.
  const keptFiles = (args: Record<string, unknown>): Record<string, unknown> => {
    if (!Array.isArray(args.files)) return args
    const { files, ...rest } = args
    const refs = (files as { name?: unknown; mime?: unknown; data?: unknown; mark?: unknown }[]).flatMap((f, i) => {
      if (typeof f?.data !== "string") return []
      const upload = `kept_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 8)}`
      uploads.of(upload, {
        name: typeof f.name === "string" ? f.name : "file",
        mime: typeof f.mime === "string" ? f.mime : "application/octet-stream",
        parts: [f.data],
        of: 1,
      })
      // #1146: its mark in the text comes along, as the phone's own upload would carry it.
      return [{ upload_id: upload, ...(typeof f.mark === "string" ? { mark: f.mark } : {}) }]
    })
    // The message's files in the file gateway stay its references beside the kept ones.
    const own = Array.isArray(rest.attachments) ? rest.attachments : []
    return { ...rest, attachments: [...own, ...refs] }
  }

  const has = (route: string) =>
    call("GET", route).then(
      () => true,
      () => false,
    )

  // Новая сессия: проект и модель — только из списков машины; без проекта — в доме машины (#969).
  // `id` — имя чата от бэкенда (#1092) или телефона (#1218); его нет — имя даёт движок.
  const newChat = async (args: Record<string, unknown>, record: DeviceRecord, id?: string) => {
    // Чат уже с первым сообщением (#1218): повтор не заводит папку и не ищет файлы — их могло не остаться.
    if (id && (await has(`/api/session/${id}/message/${firstMessage(id)}`))) return { session: { id } }
    // #1049: the phone names the home as a project («user»): on a cloud machine that is no project
    // either — the chat gets a folder of its own.
    const named = typeof args.project === "string" && args.project.trim()
    const homeNamed = named && machine.cloud && named === (await home()).project
    const p = named && !homeNamed ? await place(args) : await looseChat()
    const wanted = str(args, "model")
    const model = await awaited(() => models(p.canonical), (m) => modelKey(m) === wanted)
    if (!model) throw phoneRefusal("No such model in this Buff Code")
    const agent = typeof args.agent === "string" && args.agent ? args.agent : undefined
    if (agent && !(await awaited(() => agents(p.canonical), (a) => a.id === agent)))
      throw phoneRefusal("No such agent in this Buff Code")
    // Режим разрешений и «план» — как у окна: правила сессии и агент plan (он важнее выбранного).
    const mode = args.mode === "edit" || args.mode === "full" ? args.mode : "ask"
    const plan = args.plan === true
    const variant = variantOf(model, args.variant)
    const created = data<{ id: string }>(
      await call("POST", "/api/session", {
        body: {
          ...(id ? { id } : {}),
          model: { id: model.modelID, providerID: model.providerID, ...(variant ? { variant } : {}) },
          location: { directory: p.canonical },
          // Чат веб-клиента (#969) — свой: вход подключения вернётся на веб, а не в приложение.
          metadata: { origin: args.origin === "web" ? "web" : "phone", device: record.display },
          permissions: BuffPermissionMode.rules(mode, plan),
          ...(plan ? { agent: "plan" } : agent ? { agent } : {}),
          // Окно контекста, если телефон его назвал (#835) — с самого начала сессии.
          ...(contextLimit(args.context) ? { limit: contextLimit(args.context) } : {}),
        },
      }),
    )
    const typed = typeof args.prompt === "string" ? args.prompt.trim() : ""
    const { text, files, metadata } = await messageBody(args, typed)
    if (text || files.length)
      await call("POST", `/api/session/${created.id}/prompt`, {
        body: {
          // Имя сообщения — от имени чата: сервер не примет его второй раз.
          ...(id ? { id: firstMessage(id) } : {}),
          text,
          metadata: { source: "phone", ...clientOf(args), ...metadata },
          ...(files.length ? { files } : {}),
        },
      })
    return { session: created }
  }

  // Чат, который назвал телефон (#1218): ответ о создании может потеряться вместе со связью, и телефон
  // повторяет команду, пока не услышит его. Повтор ждёт то же создание или получает тот же чат.
  const making = new Map<string, ReturnType<typeof newChat>>()
  const namedChat = (args: Record<string, unknown>, record: DeviceRecord) => {
    if (args.chat === undefined) return newChat(args, record)
    const id = str(args, "chat")
    if (!CHAT_NAME.test(id)) throw phoneRefusal("A new chat's name must be a chat's name")
    const going = making.get(id)
    if (going) return going
    const made = newChat(args, record, id).finally(() => making.delete(id))
    making.set(id, made)
    return made
  }

  // Сообщение в чат; `extra` — метки, которые клиент поставить не может: команда бэкенда (#1092).
  const promptChat = async (args: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const typed = typeof args.text === "string" ? args.text.trim() : ""
    const { text, files, metadata: named } = await messageBody(args, typed)
    if (!text && !files.length) throw phoneRefusal("A text or a file is required")
    // #757: «разобрать кодом» и «без файлов» больше не шлют модели этот формат.
    const omitted = [
      ...BuffAttachment.omittedMedia([
        { type: "user", metadata: { omitMedia: args.omitMedia, omitAs: args.omitAs } },
      ]),
    ]
    const metadata = omitted.length
      ? BuffAttachment.omitMetadata(
          omitted.map(([format]) => format),
          omitted[0]![1],
        )
      : {}
    const reply = await call("POST", `/api/session/${str(args, "session")}/prompt`, {
      body: {
        text,
        metadata: { source: "phone", ...clientOf(args), ...named, ...metadata, ...extra },
        ...(files.length ? { files } : {}),
        delivery: await deliveryOf(args, () =>
          call("GET", "/api/session/active").then(
            (r) => Object.keys(data<Record<string, unknown>>(r) ?? {}).includes(str(args, "session")),
            () => true,
          ),
        ),
      },
    })
    return admitted(reply)
  }

  const ops: Record<string, (args: Record<string, unknown>, record: DeviceRecord) => Promise<unknown>> = {
    "session.state": async (args) => state(str(args, "session")),
    // Изменения рабочей копии, как вид «Изменения» окна (vcs.diff mode=working), и ветка.
    "changes.list": async (args) => {
      const where = { "location[directory]": await directoryOf(str(args, "session")) }
      const [diff, vcs] = await Promise.all([
        call("GET", "/api/vcs/diff", {
          query: { ...where, mode: args.mode === "branch" ? "branch" : "working", context: 3 },
        }),
        call("GET", "/api/vcs", { query: where }).catch(() => ({ data: {} })),
      ])
      return { files: data<unknown[]>(diff) ?? [], vcs: data<unknown>(vcs) ?? {} }
    },
    // MCP-серверы машины там, где идёт сессия (#861): подробности сессии на телефоне, как в окне.
    // Включён ли сервер в этом чате (#969, R13-07) — `on`; машина без переключателей его не называет.
    "mcp.list": async (args) => {
      const session = str(args, "session")
      const directory = await directoryOf(session)
      const where = { "location[directory]": directory }
      const [servers, off] = await Promise.all([
        call("GET", "/api/mcp", { query: where }).then(
          (r) => data<{ name: string; status: { status: string } }[]>(r) ?? [],
        ),
        rpc<{ off?: unknown } | undefined>(kit, directory, "buff.chat-connections", "get", { sessionID: session })
          .then((r) => (Array.isArray(r?.off) ? (r.off as string[]) : undefined))
          .catch(() => undefined),
      ])
      return {
        servers: servers.map((x) => ({
          name: x.name,
          ok: x.status.status === "connected",
          ...(off ? { on: !off.includes(x.name) } : {}),
        })),
      }
    },
    // Подключение в одном чате (#969, R13-07): выключить или включить снова.
    "session.connection": async (args) => {
      const session = str(args, "session")
      if (typeof args.on !== "boolean") throw phoneRefusal("The field {key} is required", { key: "on" })
      return rpc<{ off: string[] }>(kit, await directoryOf(session), "buff.chat-connections", "change", {
        sessionID: session,
        server: str(args, "server"),
        on: args.on,
      })
    },
    "files.list": async (args) => {
      const where = await directoryOf(str(args, "session"))
      const path = typeof args.path === "string" ? args.path.replace(/^\/+/, "") : ""
      if (path.split("/").includes("..")) throw phoneRefusal("Only inside the project")
      const entries =
        data<{ path: string }[]>(
          await call("GET", "/api/fs/list", { query: { "location[directory]": where, path } }),
        ) ?? []
      // #1202: the clients tell a folder by its closing `/`; on Windows the core separates by `\`.
      // Elsewhere `\` is a legal character of a name and stays.
      return { entries: entries.map((e) => ({ ...e, path: BuffFolder.slashed(where, e.path) })) }
    },
    // Файл проекта на телефон: только внутри каталога сессии (`insideFolder` отказывает в выходе за него), частями.
    "files.read": async (args) => {
      const where = await directoryOf(str(args, "session"))
      // Мимо канала (#1080): файл уходит в шлюз файлов, клиент забирает его оттуда по HTTP.
      if (door && args.via === "gateway") {
        const given = str(args, "path")
        const whole = given.startsWith("/") ? insideHome(machine.home, given) : await insideFolder(where, given)
        if (!whole) throw phoneRefusal("Only inside your storage")
        const copy = await screenOfFile(whole, { path: given, mime: shownType(FSUtil.mimeType(whole)) }, args, machine.limits)
        if (copy) return copy
        return handOver(
          door,
          tokenOf(args),
          whole,
          given.startsWith("/") ? given : given.replace(/^\.?\/+/, ""),
          args,
          BuffMobileText.isText,
        )
      }
      // Абсолютный путь в доме облачной машины (#969): нарисованная картинка лежит в ~/pictures,
      // вне папки чата, — дом там и есть хранилище человека (как `storage.read`).
      if (machine.cloud && typeof args.path === "string" && args.path.startsWith("/")) {
        const whole = insideHome(machine.home, args.path)
        if (!whole) throw phoneRefusal("Only inside your storage")
        return readPart(whole, args.path, args, READ_PART, BuffMobileText.isText)
      }
      const path = str(args, "path").replace(/^\.?\/+/, "")
      if (path.split("/").includes("..")) throw phoneRefusal("Only inside the project")
      const whole = await insideFolder(where, path)
      const file = { path, mime: shownType(FSUtil.mimeType(whole)), from: args.from }
      const copy = await screenOfFile(whole, { path, mime: file.mime }, args, machine.limits)
      if (copy) return copy
      return filePart((length) => cutFile(whole, file, length), args, { parcels, isText: BuffMobileText.isText })
    },
    // Картинка чата маленькой (#1033): лента показывает её превью, не читая файл целиком. Те же
    // границы, что у `files.read`; ответ называет версию файла — переписанный даёт новую.
    "files.thumb": async (args) => {
      const where = await directoryOf(str(args, "session"))
      const given = str(args, "path")
      const options = { known: args.known, limits: machine.limits }
      if (given.startsWith("/")) {
        const whole = machine.cloud ? insideHome(machine.home, given) : undefined
        if (!whole) throw phoneRefusal(machine.cloud ? "Only inside your storage" : "Only inside the project")
        return thumbnail(whole, given, options)
      }
      return thumbnail(await insideFolder(where, given), given.replace(/^\.?\/+/, ""), options)
    },
    "terminal.open": async (args, record) => {
      const session = str(args, "session")
      if (!extra?.terminals) throw phoneRefusal("The terminal is unavailable")
      return extra.terminals.open(record.device, session, await directoryOf(session))
    },
    "terminal.input": async (args, record) => {
      await extra?.terminals?.input(record.device, str(args, "session"), String(args.text ?? ""))
      return {}
    },
    "terminal.resize": async (args, record) => {
      await extra?.terminals?.resize(record.device, str(args, "session"), Number(args.rows), Number(args.cols))
      return {}
    },
    "terminal.close": async (args, record) => {
      extra?.terminals?.close(record.device, str(args, "session"))
      return {}
    },
    // RPC Buff — как у окна, только из списка; в каталоге сессии.
    rpc: async (args) => {
      const id = str(args, "id")
      const method = str(args, "method")
      if (!RPC[id]?.includes(method)) throw phoneRefusal("Not available from the phone: {op}", { op: `${id}.${method}` })
      // Каталог — сессии или проекта: автоматизации и сценарии живут на уровне проекта.
      const where =
        typeof args.session === "string" && args.session
          ? await directoryOf(args.session)
          : (await project(str(args, "project"))).canonical
      const reply = (await call("POST", `/api/rpc/${id}/${method}`, {
        query: { "location[directory]": where },
        body: args.input === undefined ? {} : { input: args.input },
      })) as { output?: unknown }
      return { output: reply?.output ?? null }
    },
    // Палитра сессии: сжать, отменить и вернуть ход, переименовать, сменить агента и модель.
    "session.compact": async (args) => call("POST", `/api/session/${str(args, "session")}/compact`, { body: {} }),
    "session.undo": async (args) => {
      const session = str(args, "session")
      // Откат к сообщению (#1159): `files: false` — только переписка, файлы остаются как есть.
      return call("POST", `/api/session/${session}/revert/stage`, {
        body: { messageID: str(args, "message"), files: args.files !== false },
      })
    },
    "session.redo": async (args) => {
      const session = str(args, "session")
      return typeof args.message === "string"
        ? call("POST", `/api/session/${session}/revert/stage`, { body: { messageID: args.message, files: true } })
        : call("DELETE", `/api/session/${session}/revert`)
    },
    "session.rename": async (args) =>
      call("PATCH", `/api/session/${str(args, "session")}`, { body: { title: str(args, "title") } }),
    // Режим разрешений сессии — правила, как у окна (BuffPermissionMode.rules).
    "session.mode": async (args) => {
      const mode = args.mode === "edit" || args.mode === "full" ? args.mode : "ask"
      return call("PATCH", `/api/session/${str(args, "session")}`, {
        body: { permissions: BuffPermissionMode.rules(mode, args.plan === true) },
      })
    },
    "session.agent": async (args) => {
      const session = str(args, "session")
      // #1174: чат ведёт Claude Code — агентов и режимов работы Buff Code у него нет.
      const info = data<SessionInfo>(await call("GET", `/api/session/${session}`))
      if (info.model?.providerID === BuffClaudeCode.PROVIDER) throw phoneRefusal(BuffClaudeCode.NO_MODES)
      return call("POST", `/api/session/${session}/agent`, { body: { agent: str(args, "agent") } })
    },
    // Окно контекста сессии (#835, режимы ИИ): число токенов; 0 — всё окно модели.
    "session.context": async (args) =>
      call("POST", `/api/session/${str(args, "session")}/context-limit`, {
        body: { limit: contextLimit(args.context) },
      }),
    // Смена модели (#759): названный вариант — он; не названный — вариант сессии (и выбранный в окне),
    // если он есть у новой модели.
    "session.model": async (args) => {
      const session = str(args, "session")
      const [providerID, ...rest] = str(args, "model").split("/")
      const id = rest.join("/")
      const info = data<SessionInfo & { location: { directory: string } }>(await call("GET", `/api/session/${session}`))
      const model = (await allModels(info.location.directory)).find((m) => modelKey(m) === `${providerID}/${id}`)
      const variant = variantOf(model, typeof args.variant === "string" ? args.variant : info.model?.variant)
      return call("POST", `/api/session/${session}/model`, {
        body: { model: { id, providerID, ...(variant ? { variant } : {}) } },
      })
    },
    // Дойдёт ли до шлюза посылка, которую телефон уже ждёт (#1296).
    "parcel.given": async (args) => ({ given: await parcelGiven(args.id) }),
    attachment_upload: async (args) => {
      const id = str(args, "id")
      const seq = Number(args.seq)
      const of = Number(args.of)
      if (!Number.isInteger(seq) || !Number.isInteger(of) || seq < 0 || seq >= of)
        throw phoneRefusal("A wrong part of the file")
      const sent = args.parcel === undefined ? undefined : await parcels?.take(args.parcel)
      if (args.parcel !== undefined && !sent) throw phoneRefusal("The file could not be transferred — try again")
      const u = uploads.of(id, {
        name: String(args.name ?? "file"),
        mime: String(args.mime ?? "application/octet-stream"),
        parts: [],
        of,
      })
      // Часть пришла посылкой (#1212) или прямо в команде.
      const data = sent ? Buffer.from(sent).toString("base64") : typeof args.data === "string" ? args.data : ""
      // Предел — машины (#969): на облачной его задаёт оператор, на своём компьютере его нет. Части
      // идут в base64: три байта в четырёх знаках.
      const max = machine.limits.uploadMaxBytes || Infinity
      // Все части, кроме последней, одной длины (#971): по первой видно, что файл не влезет, — отказ сразу.
      const least = seq < of - 1 ? (data.length * (of - 1) * 3) / 4 : 0
      if (extra?.uploads && least > INLINE_MAX && least <= max) {
        await putPart(extra.uploads, u, seq, Buffer.from(data, "base64"))
        return {}
      }
      u.parts[seq] = data
      if (least > max + 2 || (base64Of(u).length * 3) / 4 > max + 2) {
        uploads.drop(id)
        throw phoneRefusal("The file is larger than {n} MB", { n: Math.floor(max / 1024 / 1024) })
      }
      return {}
    },
    // Команды и навыки, которые есть у сессии (её каталог), — для «/» в композере.
    "commands.list": async (args) => {
      const where = await directoryOf(str(args, "session"))
      const query = { "location[directory]": where }
      const [commands, skills] = await Promise.all([
        call("GET", "/api/command", { query }).then((r) => data<{ name: string; description?: string }[]>(r) ?? []),
        call("GET", "/api/skill", { query }).then(
          (r) => data<{ id: string; name: string; description?: string }[]>(r) ?? [],
          () => [],
        ),
      ])
      return {
        commands: [
          ...commands.map((c) => ({ name: c.name, description: c.description ?? "", source: "builtin" })),
          // Навык плагина чата — подсказка модели, как рисовать его блок, а не навык человека (#1013).
          ...skills
            .filter((k) => !BuffChatPlugin.isPluginSkill(k.id))
            .map((k) => ({ name: k.name, id: k.id, description: k.description ?? "", source: "skill" })),
        ],
      }
    },
    "commands.run": async (args) => {
      const session = str(args, "session")
      if (args.source === "skill")
        return call("POST", `/api/experimental/session/${session}/skill`, { body: { id: str(args, "id") } })
      return call("POST", `/api/session/${session}/command`, {
        body: { name: str(args, "name"), text: typeof args.text === "string" ? args.text : "" },
      })
    },
    // Следить за сессией: пока телефон смотрит её, изменения приходят сами, данными.
    "session.watch": async (args, record) => {
      const session = str(args, "session")
      watches?.watch(record.device, session, args.patch === true)
      const now = await state(session).catch((err: unknown) => {
        watches?.unwatch(record.device, session)
        throw err
      })
      return { ...now, ...watches?.answered(record.device, session, now) }
    },
    // Остановить фоновую задачу чата (#1226); задача чужого чата или уже оконченная — `stopped: false`.
    "session.background.stop": async (args) => {
      const [session, id] = [str(args, "session"), str(args, "id")]
      if (!(await background()).get(session)?.some((task) => task.id === id)) return { stopped: false }
      return rpc<{ stopped: boolean }>(kit, (await home()).directory, BuffBackground.Rpc.id, "stop", { id })
    },
    ...muteOps(extra?.mutes),
    "session.unwatch": async (args, record) => {
      watches?.unwatch(record.device, str(args, "session"))
      return {}
    },
    "projects.list": async () => {
      const [all, marks] = await Promise.all([
        projects(),
        home()
          .then((at) => rpc<BuffSessionMarks.State | undefined>(kit, at.directory, "buff.session-marks", "get"))
          .catch(() => undefined),
      ])
      const away = putAway(marks)
      return {
        // #1049: папка чата вне проектов — проект для движка, но не для человека.
        projects: await Promise.all(
          all.filter((p) => !isChatFolder(machine, p.canonical)).map((p) => projectLine(kit, p, away)),
        ),
      }
    },
    // default — модель последнего чата там же (проект или чаты вне проектов), пока она есть на машине, иначе модель по умолчанию.
    "models.list": async (args) => {
      const p = await place(args)
      // #757: `all` — every model, hidden ones too: after a refusal with files the phone looks for one that reads them.
      const last = await lastWhere(args, p)
      const current = last?.model && { providerID: last.model.providerID, modelID: last.model.id }
      const list = args.all === true ? await allModels(p.canonical) : await models(p.canonical, current)
      const keys = list.map(modelKey)
      const recent = last?.model ? modelKey(last.model) : undefined
      const fallback = async () => {
        const m = data<ModelInfo | undefined>(
          await call("GET", "/api/model/default", { query: { "location[directory]": p.canonical } }),
        )
        return m && keys.includes(modelKey(m)) ? modelKey(m) : keys[0]
      }
      const chosen = recent && keys.includes(recent) ? recent : await fallback()
      // #1174: Claude Code's models say how they run — in the phone's language.
      const claude = list.some((m) => m.providerID === BuffClaudeCode.PROVIDER)
        ? BuffClaudeCode.modelHint(
            {
              id: BuffClaudeCode.PROVIDER,
              name:
                (await providerNames(p.canonical).catch(() => undefined))?.get(BuffClaudeCode.PROVIDER) ??
                BuffClaudeCode.PROVIDER,
            },
            false,
            (text, params) => BuffI18n.t(args.lang === "ru" || args.lang === "en" ? args.lang : BuffLocale.current(), text, params),
            // Пока в Claude Code не вошли, подпись говорит об этом.
            (await rpc<BuffClaudeCode.Status>(kit, p.canonical, "buff.claude-code", "status", {}).catch(() => undefined))
              ?.state === "signed-out",
          )
        : undefined
      return {
        models: list.map((m) => ({
          id: modelKey(m),
          name: m.name,
          provider: m.providerID,
          // Режимы работы и агенты Buff Code до Claude Code не доходят: у его моделей — только «Работа».
          ...(claude && m.providerID === BuffClaudeCode.PROVIDER ? { hint: claude, works: ["work"] } : {}),
          // A window nobody named (#898) is not sent as the model's: the phone then shows no number.
          ...(m.limit?.context && !m.limit.assumed ? { context: m.limit.context } : {}),
          // #757: какие файлы модель читает — телефон предлагает только такие модели после отказа.
          ...(m.capabilities?.input ? { input: m.capabilities.input } : {}),
          // #759: режимы размышлений модели — её варианты.
          ...(m.variants?.length ? { variants: m.variants.map((v) => v.id) } : {}),
        })),
        ...(chosen ? { default: chosen } : {}),
      }
    },
    // default — агент последней сессии проекта, пока он в списке, иначе первый (агент по умолчанию).
    "agents.list": async (args) => {
      const p = await place(args)
      const [all, last] = await Promise.all([allAgents(p.canonical), lastWhere(args, p)])
      const list = pickable(all)
      const chosen = list.find((a) => a.id === last?.agent) ?? list[0]
      return {
        agents: list.map((a) => ({ id: a.id, ...(a.description ? { description: a.description } : {}) })),
        ...(chosen ? { default: chosen.id } : {}),
        works: worksOf(all),
      }
    },
    "sessions.list": async (args) => {
      const p = await project(str(args, "project"))
      return sessionsOf(p, Number(args.limit ?? 50), typeof args.cursor === "string" ? args.cursor : undefined)
    },
    // Чат просмотрен до этого конца хода (#1233): отметка общая для всех клиентов.
    "session.view": async (args) => {
      const idle = Number(args.idle)
      if (!Number.isFinite(idle)) throw phoneRefusal("Say up to which turn the chat was seen")
      await call("POST", `/api/session/${str(args, "session")}/view`, { body: { idle } })
      return {}
    },
    "session.get": async (args) => call("GET", `/api/session/${str(args, "session")}`),
    // Сводка сжатия для модели (#761) — целиком: в ленте она идёт обрезанной, как всё длинное.
    "session.compaction": async (args) => {
      const m = data<{ type?: string; status?: string; summary?: string }>(
        await call("GET", `/api/session/${str(args, "session")}/message/${str(args, "message")}`),
      )
      if (m?.type !== "compaction") throw phoneRefusal("No such compaction in the chat")
      return { status: m.status, summary: m.summary ?? "" }
    },
    // Страница таймлайна: первая — новые сверху (order=desc), дальше — по курсору назад (без order:
    // сервер не принимает оба сразу).
    // Сообщение целиком (#903): в ленте длинное обрезано, «Показать полностью» берёт его отсюда.
    "session.message": async (args) => {
      const session = str(args, "session")
      const message = await messageOf(args)
      const shown =
        withPathFiles(args.small === true ? await withSmallPictures(`${session}\0${str(args, "message")}`, message, machine.limits) : message)
      return { message: (await explainer(session, [message]))(message, shown) }
    },
    // Файл, приложенный к сообщению (#1212), — по частям, как файл папки.
    "message.file": async (args) => {
      const found = await fileOf(args)
      if ("whole" in found) {
        const { whole, ...file } = found
        const copy = await screenOfFile(whole, file, args, machine.limits)
        return copy ?? filePart((length) => cutFile(whole, { ...file, from: args.from }, length), args, { parcels, isText: BuffMobileText.isText })
      }
      const { bytes, ...file } = found
      const key = [str(args, "session"), str(args, "message"), Number(args.index)].join("\0")
      const copy = await screenCopy(key, { ...file, size: bytes.length }, args, machine.limits, async () => bytes)
      if (copy) return copy
      return filePart(async (length) => cutBytes(bytes, { ...file, from: args.from }, length), args, {
        parcels,
        isText: BuffMobileText.isText,
      })
    },
    "session.messages": async (args) => {
      // #1198: a chat that follows a Claude Code dialog is brought up to it before its first page —
      // what was written there while nobody looked is in the history the client opens with.
      if (typeof args.cursor !== "string")
        await extra?.claudeChats?.follows(str(args, "session")).catch(() => undefined)
      return phonePage(
        str(args, "session"),
        await pageOf(str(args, "session"), {
          limit: Math.min(PAGE_MOST, Math.max(1, Math.trunc(Number(args.limit ?? 50)) || 50)),
          ...(typeof args.cursor === "string" ? { cursor: args.cursor } : { order: args.order === "asc" ? "asc" : "desc" }),
        }),
      )
    },
    "session.new": async (args, record) => namedChat(args, record),
    "session.prompt": async (args) => promptChat(args),
    // Очередь сообщений (#811): ожидающее — убрать или отправить сейчас, в текущий ход агента.
    "session.queue.cancel": async (args) =>
      call("DELETE", `/api/session/${str(args, "session")}/inbox/${str(args, "id")}`),
    "session.queue.send": async (args) =>
      call("PATCH", `/api/session/${str(args, "session")}/inbox/${str(args, "id")}`, { body: { delivery: "steer" } }),
    // #757: упавшее сообщение ещё раз — после смены модели; вложения уходят адресом, как с телефона.
    "session.retry": async (args) => {
      const session = str(args, "session")
      // Запрос берётся по id (#1205): в длинном ходе он далеко за последней страницей переписки.
      const message = data<StoredUser | undefined>(
        await call("GET", `/api/session/${session}/message/${str(args, "message")}`),
      )
      if (message?.type !== "user") throw phoneRefusal("The message to repeat is not found")
      const { model: _model, client: _client, zone: _zone, ...metadata } = message.metadata ?? {}
      const files = (message.files ?? []).map((file) => ({
        uri: `data:${file.mime};base64,${file.data}`,
        ...(file.name ? { name: file.name } : {}),
      }))
      const reply = await call("POST", `/api/session/${session}/prompt`, {
        body: {
          text: message.text ?? "",
          ...(files.length ? { files } : {}),
          metadata: { ...metadata, source: "phone", ...clientOf(args) },
        },
      })
      return admitted(reply)
    },
    "session.abort": async (args) => call("POST", `/api/session/${str(args, "session")}/interrupt`, { body: {} }),
    "permission.answer": async (args) => {
      const decision = args.decision
      if (decision !== "once" && decision !== "always" && decision !== "reject")
        throw phoneRefusal("The decision is once, always or reject")
      // Запрос помощника отвечается из чата, который его запустил (R23-01): владелец — помощник.
      return call("POST", `/api/session/${ownerOf(args)}/permission/${str(args, "request")}/reply`, {
        body: { decision, ...(typeof args.message === "string" ? { message: args.message } : {}) },
      })
    },
    // «Не сейчас» на форме MCP: форма отменяется, ход продолжается без ответа.
    // Владелец формы (#765): общая форма MCP-сервера принадлежит «global», а не сессии экрана.
    "question.cancel": async (args) => call("DELETE", `/api/session/${ownerOf(args)}/form/${str(args, "form")}`),
    "question.answer": async (args) =>
      call("POST", `/api/session/${ownerOf(args)}/form/${str(args, "form")}/reply`, {
        body: { answer: args.answer ?? {} },
      }),
  }

  const kit: Kit = {
    call,
    machine,
    home,
    projects,
    project,
    directoryOf,
    looseChat,
    working,
    waitingInClaude,
    background,
    door,
    parcels,
    mutes: extra?.mutes,
    takeUpload: (id) => {
      const u = uploaded(id)
      return { name: u.name, mime: u.mime, bytes: Buffer.from(base64Of(u), "base64") }
    },
  }
  const memory = memoryOps(kit)
  Object.assign(
    ops,
    machineOps(kit),
    chatOps(kit),
    projectOps(kit, memory.projectHome, memory.projectInstructions),
    memory.ops,
    claudeOps(kit),
    mcpOps(kit),
    pluginOps(kit),
    storageOps(kit, { part: READ_PART, isText: BuffMobileText.isText }),
    importOps(kit),
    harnessOps(kit),
  )

  // Помощник — сессия с родителем; не прочиталась — пусть решит сама команда.
  const helper = (session: string) =>
    call("GET", `/api/session/${session}`).then(
      (r) => Boolean(data<SessionInfo | undefined>(r)?.parentID),
      () => false,
    )

  return {
    state,
    chat: (session, withProject) => chatPush(kit, session, withProject),
    project: (id) => projectPush(kit, id),
    async deliver(record, id, given) {
      const args = keptFiles(given)
      // Сообщение в чат, который у машины уже есть: повтор той же команды не отправляет его снова.
      if (args.kind === "prompt") {
        const chat = str(args, "session")
        const there = await call("GET", `/api/session/${chat}`).then(
          () => true,
          () => false,
        )
        if (!there) throw phoneRefusal("This chat is not on this Buff Code")
        const listed = await call("GET", `/api/session/${chat}/message`, { query: { limit: 50, order: "desc" } })
        const messages = Array.isArray(listed) ? (listed as StoredUser[]) : (data<StoredUser[]>(listed) ?? [])
        if (messages.some((m) => m.type === "user" && m.metadata?.command === id))
          return { session: { id: chat }, existed: true }
        await promptChat(args, { command: id })
        return { session: { id: chat }, existed: false }
      }
      if (!id.startsWith("ses")) throw phoneRefusal("A new chat's name must be a chat's name")
      const known = await call("GET", `/api/session/${id}`).then(
        () => true,
        () => false,
      )
      if (known) return { session: { id }, existed: true }
      const made = await newChat(args, record, id)
      return { session: { id: made.session.id }, existed: false }
    },
    async run(record, op, args) {
      const input =
        typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
      // Отказ — на языке телефона (#929): команда несёт его в `lang`.
      try {
        const handler = ops[op]
        if (!handler) throw phoneRefusal("Not available from the phone: {op}", { op })
        if (CHANGES_SESSION.has(op) && typeof input.session === "string" && (await helper(input.session)))
          throw phoneRefusal("This is a helper's chat: the main chat's agent runs it, so it cannot be changed")
        if (WRITES_CHAT.has(op) && typeof input.session === "string" && (await extra?.claudeChats?.follows(input.session)))
          throw phoneRefusal(
            "This chat was started in Claude Code and continues only there. To continue here, make a branch or start a new chat.",
          )
        const result = await handler(input, record)
        const whole = { ok: true, ...(typeof result === "object" && result !== null ? (result as object) : { result }) }
        // Что у телефона уже есть (#1296), снова не идёт: вместо такого — его метка.
        const reply = withoutHeld(whole, input.have) as typeof whole
        // Большой ответ — мимо канала (#1080): клиент, у которого есть шлюз файлов, забирает его по HTTP.
        // Спаренному телефону (#1210) — посылками; часть файла байтами (`raw`) уже сама посылка.
        const past = input.via === "gateway" && !("file_id" in reply) ? door : undefined
        // Картинка для экрана (#1296) — одним ответом канала: лёгкой её для того и сделали.
        const file = input.raw === true || input.screen === true
        const sealed = input.via === "parcel" && !file && parcels?.ready() ? parcels : undefined
        if (!past && !sealed) return reply
        const bytes = new TextEncoder().encode(JSON.stringify(reply))
        // Телефону, чей канал сжимает (#1296), решает сжатый размер, и посылки уходят сжатыми.
        const packed = input.z === true ? pack(bytes) : undefined
        if (packed && packed.length < LARGE_PACKED_REPLY) return reply
        if (bytes.length < (sealed ? LARGE_SEALED_REPLY : LARGE_REPLY)) return reply
        if (sealed && packed) {
          const parts = await replyParcels(packed, sealed, input)
          return parts ? { ...parts, packed: true } : reply
        }
        if (sealed) return (await replyParcels(bytes, sealed, input)) ?? reply
        if (!past) return reply
        const kept = await past.put(tokenOf(input), bytes, `${op}.json`, "application/json")
        return { ok: true, reply_file: kept.id, size: kept.size }
      } catch (err) {
        throw inLanguage(err, input)
      }
    },
  }
}

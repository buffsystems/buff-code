// Buff (#969): общее для групп команд мобильного API — файл `api.ts` вырос, новые команды лежат
// по группам (`api-*.ts`), а то, что им нужно от соседей, приходит одним набором.
import type { DeviceRecord, Parcels } from "@buff/mobile-protocol"
import type { Mutes } from "./mutes.js"
import type { BuffBackground } from "@opencode/schema/buff-background"
import { BuffFolder } from "@opencode/schema/buff-folder"
import type { Call } from "./api.js"
import path from "node:path"
import type { FilesDoor } from "./files-door.js"
import { phoneRefusal } from "./refusal.js"

export type Op = (args: Record<string, unknown>, record: DeviceRecord) => Promise<unknown>
export type Ops = Record<string, Op>

export interface ProjectRow {
  id: string
  canonical: string
  name?: string
  description?: string
  icon?: { color?: string }
  time: { updated: number }
}

/** Название проекта (#1235): имя, данное человеком; пустое или не заданное — имя папки. */
export const projectName = (p: Pick<ProjectRow, "name" | "canonical">): string =>
  p.name || BuffFolder.nameOf(p.canonical)

/** Пределы машины для клиента: на облачной их задаёт оператор (BUFF_CLOUD_LIMITS). */
export interface MachineLimits {
  /** Самый большой файл от клиента; 0 — предела нет: на своём компьютере его ставить незачем (#1303). */
  uploadMaxBytes: number
  /**
   * Прежняя мера (#969): знаков заметок в чате. Оглавление памяти (#1137) мерится строками и байтами;
   * движок применяет это число, только когда оператор назвал его и не назвал `memoryIndexMaxBytes`
   * (memory-limits.ts).
   */
  memoryMaxChars: number
  mcpServersMax: number
  /** Самый большой архив выгрузки для импорта переписок (#973). */
  importMaxBytes: number
  /** Длинная сторона превью картинки в пикселях (#1033); не задана — 480. */
  thumbSide?: number
  /** Картинка тяжелее этого для превью не раскодируется (#1033); не задано — 32 МБ. */
  thumbSourceMaxBytes?: number
  /** Сколько чатов самое большее отдаёт один ответ поиска (#1032); не задано — 50. */
  searchPageMax?: number
  /** Вставка от стольких строк сворачивается в блок «[Текст N]» (#1146); не задано — своё у клиента (3). */
  pasteFoldLines?: number
  /** Вставка длиннее стольких знаков сворачивается в блок «[Текст N]» (#1146); не задано — своё у клиента (150). */
  pasteFoldChars?: number
}

/** Что машина знает о себе: домашний каталог, облачная ли она и её пределы. */
/** Слова облачного уровня (#1052), как их задал оператор: модель уровня — `gw/<id>`. */
export interface TierWords {
  id: string
  name: { ru: string; en: string }
  hint: { ru: string; en: string }
  /** Whose models the tiers are (#1097): a Buff-signed computer's `buff-account`; none — the cloud's `gw`. */
  provider?: string
}

export interface Machine {
  home: string
  cloud: boolean
  limits: MachineLimits
  /** Названия и подсказки облачных уровней (#1052) в порядке оператора; не прислал — нет. */
  tiers?: TierWords[]
}

/** Чат → его фоновые задачи (#1226); чат ждёт, а задачи не названы — список пуст. */
export type BackgroundWork = ReadonlyMap<string, readonly BuffBackground.Task[]>

/** Строка чата: сколько ответов пришло с последнего просмотра (#1233); нет новых — поля нет. */
export const unreadOf = (chat: { unread?: number }): { unread?: number } => (chat.unread ? { unread: chat.unread } : {})

/** Чат на экране: конец последнего хода, который ещё не видели (#1233), — до него и отмечают просмотр. */
export const unviewedOf = (chat: { time?: { idle?: number; viewed?: number } } | undefined): { unviewed?: number } => {
  const idle = chat?.time?.idle
  return idle !== undefined && idle > (chat?.time?.viewed ?? 0) ? { unviewed: idle } : {}
}

/** Поля строки чата о фоновой работе: ждёт ли её (ход закончен) и сколько задач идёт. */
export function heldOf(
  work: BackgroundWork,
  id: string,
  running: boolean,
): { background?: true; backgroundTasks?: number } {
  const tasks = work.get(id)
  if (!tasks) return {}
  return { ...(running ? {} : { background: true }), ...(tasks.length ? { backgroundTasks: tasks.length } : {}) }
}

export interface Kit {
  call: Call
  machine: Machine
  /** Дом машины как проект движка: чаты вне проектов идут в нём. */
  home(): Promise<{ project: string; directory: string }>
  projects(): Promise<ProjectRow[]>
  /** Проект из списка машины; неизвестный — отказ. */
  project(id: string): Promise<ProjectRow>
  directoryOf(session: string): Promise<string>
  /** Чаты в работе: ход ведёт движок или Claude Code ведёт диалог, за которым чат идёт (#1198). */
  working(): Promise<Set<string>>
  /** Чаты, чей диалог ждёт ответа человека в самом Claude Code (#1232). */
  waitingInClaude(): Promise<string[]>
  /** Чаты, чья фоновая работа ещё идёт (#1215): ход может быть закончен, а чат продолжит сам. */
  background(): Promise<BackgroundWork>
  /** Дверь файлов облачной машины (#1080): файлы мимо канала. Нет — файлы идут частями по каналу. */
  door?: FilesDoor
  /** Посылки через файловый шлюз (#1212). Нет — файлы идут частями по каналу. */
  parcels?: Parcels
  /** Уведомления, выключенные на телефонах (#1243). */
  mutes?: Mutes
  /** Загруженный частями файл (`attachment_upload`) — целиком и один раз; не догрузился — отказ. */
  takeUpload(id: string): { name: string; mime: string; bytes: Buffer }
  /**
   * Где начинается чат вне проектов (#1049): на облачной машине — своя новая папка в ~/chats,
   * на своём компьютере — дом машины.
   */
  looseChat(): Promise<{ id: string; canonical: string }>
}

/**
 * Whether a path is the folder itself or lies in it — by the system's own separator (#1210): on
 * Windows a path runs through `\\`, and a comparison by `/` finds nothing inside any folder.
 */
export function within(folder: string, whole: string, paths: Pick<typeof path, "relative" | "isAbsolute" | "sep"> = path) {
  const relative = paths.relative(folder, whole)
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative))
}

/** Папка чатов вне проектов облачной машины (#1049): у каждого такого чата своя папка в ней. */
export const chatsRoot = (machine: Machine): string => path.join(machine.home, "chats")

/** Папка чата вне проектов (#1049): для движка это проект, для человека — нет. */
export const isChatFolder = (machine: Machine, directory: string): boolean =>
  machine.cloud && directory.startsWith(`${chatsRoot(machine)}/`)

/** Проект машины, который человек видит проектом: не дом и не папка чата (#1049). */
export const isProjectOf = (
  machine: Machine,
  home: { project: string },
  p: { id: string; canonical: string },
): boolean => p.id !== home.project && !isChatFolder(machine, p.canonical)

/** Имя папки нового чата (#1049): день и шесть случайных знаков — `2026-12-01-k3x9q2`. */
export const chatFolderName = (now: Date, random: () => number = Math.random): string =>
  `${now.toISOString().slice(0, 10)}-${Array.from({ length: 6 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(random() * 36)]).join("")}`

/** Где начата сессия (#861): телефон, терминал (TUI) или окно — у прочих сессий метки нет. Чат
 *  веб-клиента (#969) в списках — телефонный: приложения, не знающие «web», он не ломает. */
export function sessionOrigin(value: unknown): "phone" | "console" | "window" {
  if (value === "web") return "phone"
  return value === "phone" || value === "console" ? value : "window"
}

export const data = <T>(reply: unknown): T => (reply as { data: T }).data

export const str = (args: Record<string, unknown>, key: string): string => {
  const v = args[key]
  if (typeof v !== "string" || !v.trim()) throw phoneRefusal("The field {key} is required", { key })
  return v.trim()
}

/** Вызов RPC Buff в каталоге: ответ — его `output`. */
export const rpc = async <T>(kit: Kit, directory: string, id: string, method: string, input?: unknown): Promise<T> => {
  const reply = (await kit.call("POST", `/api/rpc/${id}/${method}`, {
    query: { "location[directory]": directory },
    body: input === undefined ? {} : { input },
  })) as { output?: T }
  return reply?.output as T
}

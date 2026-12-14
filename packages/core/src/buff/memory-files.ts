export * as BuffMemoryFiles from "./memory-files.js"

import { createHash } from "node:crypto"
import path from "node:path"
import type { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"
import { InstructionFiles } from "../instructions/files.js"

/**
 * Где лежат файлы памяти для каталога (#446, #1137): файлы инструкций пользователя и проекта — во
 * всех каталогах от корня проекта вниз до открытого, под всеми именами, какие читает ядро
 * (`InstructionFiles`), — и оглавления памяти аккаунта и проекта. Без ввода-вывода.
 */
export interface Place {
  readonly path: string
  readonly scope: BuffMemory.Scope
  /** Оглавление памяти (MEMORY.md каталога памяти, #969, #1137), а не инструкции. */
  readonly notes?: true
  /** Имя другого клиента (`CLAUDE.md` и его родня): читается по правилу совместимости. */
  readonly compat?: true
}

const NAME = "AGENTS.md"
/** Каталог памяти (#1137): оглавление и по файлу на запись. */
const STORE = "memory"

/** Память аккаунта — в каталоге конфигурации пользователя. */
export const accountDir = (user: string) => path.join(user, STORE)

/**
 * Память проекта — в данных Buff у пользователя, не в репозитории: одна на проект, общая для всех
 * его рабочих деревьев. `canonical` — главный каталог проекта (у рабочего дерева — каталог
 * основного дерева; вне git — сам рабочий каталог); имя каталога памяти — его имя и отпечаток пути.
 */
export const projectDir = (data: string, canonical: string) =>
  path.join(
    data,
    STORE,
    `${BuffMemoryEntry.slug(path.basename(canonical)) || "project"}-${createHash("sha256").update(canonical).digest("hex").slice(0, 12)}`,
  )

export interface Where {
  readonly user: string
  readonly root: string
  readonly directory: string
  readonly home?: string
  /** Данные Buff у пользователя и главный каталог проекта: где лежит память проекта. */
  readonly data: string
  readonly canonical?: string
}

const inside = (input: Where) => input.directory === input.root || input.directory.startsWith(input.root + path.sep)
// В доме пользователя (чат вне проекта) памяти проекта нет: всё, что запомнено там, — память аккаунта.
const hasProject = (input: Where) => inside(input) && input.root !== input.home

/** Каталоги памяти: аккаунта и — в проекте — проекта. */
export function dirs(input: Where): { account: string; project?: string } {
  return {
    account: accountDir(input.user),
    ...(hasProject(input) ? { project: projectDir(input.data, input.canonical ?? input.root) } : {}),
  }
}

/** Прежние файлы заметок (#969): `MEMORY.md` у пользователя и в корне проекта. Их больше не читают. */
export function legacy(input: Where): { account: string; project?: string } {
  return {
    account: path.join(input.user, BuffMemoryEntry.INDEX),
    ...(hasProject(input) ? { project: path.join(input.root, BuffMemoryEntry.INDEX) } : {}),
  }
}

/**
 * `home` — дом пользователя: каталог в нём самом — чат вне проекта, заметок проекта там нет
 * (всё, что запоминается вне проекта, — память аккаунта).
 */
export function places(input: Where): Place[] {
  const user: Place[] = [
    { path: path.join(input.user, NAME), scope: "user" },
    // Свой файл другого клиента у пользователя.
    ...(input.home
      ? [{ path: path.join(input.home, ".claude", "CLAUDE.md"), scope: "user", compat: true } as const]
      : []),
  ]
  const memory = dirs(input)
  const index = (dir: string) => path.join(dir, BuffMemoryEntry.INDEX)
  const userNotes: Place = { path: index(memory.account), scope: "user", notes: true }
  if (!inside(input)) return [...user, userNotes]
  const below = path.relative(input.root, input.directory).split(path.sep).filter(Boolean)
  const directories = below.map((_, index) => path.join(input.root, ...below.slice(0, index + 1)))
  return [
    ...user,
    ...[input.root, ...directories].flatMap((directory) =>
      InstructionFiles.inDirectory(directory).map(
        (item): Place => ({ path: item.path, scope: "project", ...(item.compat ? { compat: true } : {}) }),
      ),
    ),
    userNotes,
    ...(memory.project ? [{ path: index(memory.project), scope: "project", notes: true } satisfies Place] : []),
  ]
}

/**
 * Выключатели прежних файлов заметок переходят на новые места: что было выключено, выключено и
 * теперь. Ответ — что выключить и что убрать из списка выключенного.
 */
export function rekey(off: ReadonlySet<string>, moved: readonly (readonly [string | undefined, string | undefined])[]) {
  const pairs = moved.filter((pair): pair is [string, string] => !!pair[0] && !!pair[1] && off.has(pair[0]))
  return { off: pairs.map((pair) => pair[1]), forget: pairs.map((pair) => pair[0]) }
}

/** Файлы заметок среди мест: аккаунта и — в проекте — проекта. */
export function notes(all: readonly Place[]): { account: string; project?: string } {
  const project = all.find((place) => place.notes && place.scope === "project")?.path
  return {
    account: all.find((place) => place.notes && place.scope === "user")!.path,
    ...(project ? { project } : {}),
  }
}

/**
 * Что показать: существующие файлы, два места, куда пишут первым делом, — общий и корень проекта, —
 * и оба оглавления памяти, даже когда их ещё нет. Имена другого клиента — только когда совместимость
 * не выключена (`none`).
 */
export function shown(
  all: readonly Place[],
  existing: ReadonlySet<string>,
  compat: InstructionFiles.Compat = "fallback",
): Place[] {
  const first = new Set([
    all.find((place) => place.scope === "user" && !place.notes),
    all.find((place) => place.scope === "project" && !place.notes),
  ])
  return all.filter(
    (place) => place.notes || first.has(place) || (existing.has(place.path) && !(place.compat && compat === "none")),
  )
}

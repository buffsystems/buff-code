export * as BuffMemoryPlugin from "./memory.js"

import path from "node:path"
import { Duration, Effect, Option, Schedule } from "effect"
import type { Scope } from "effect"
import { define, type Context } from "@opencode/plugin/effect/plugin"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { InstructionDiscovery } from "../instruction-discovery.js"
import type { BuffAgentMemory } from "./agent-memory.js"
import { Bus } from "../bus.js"
import { Session } from "../session.js"
import { BuffMemoryBackground } from "./memory-background.js"
import { BuffMemoryPasses } from "./memory-passes.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import { BuffMemoryTool } from "./memory-tool.js"
import { BuffDisabled } from "./disabled.js"
import { BuffMemoryFiles } from "./memory-files.js"
import { BuffMemoryIndex } from "./memory-index.js"
import { BuffMemoryModel } from "./memory-model.js"
import { BuffMemoryRpc } from "./memory-rpc.js"
import { BuffMemoryPause } from "./memory-pause.js"
import { BuffMemoryState } from "./memory-state.js"
import { BuffMemoryLimits } from "./memory-limits.js"
import { sentLimits } from "./mobile/api-machine.js"
import { Config } from "../config.js"
import { ConfigEntryObserver } from "../config/plugin/entry-observer.js"

/**
 * Память из интерфейса (#446): файлы AGENTS.md — общий у пользователя и файлы проекта.
 * Список, чтение и запись, выключатель у файла и общий. Выключенный файл остаётся на диске,
 * но модель его не получает; общий выключатель действует и на файлы вложенных каталогов,
 * которые ядро подгружает по ходу работы. Что выключено, хранится у пользователя.
 *
 * Плагин стоит после загрузчика файлов памяти: исключить можно только уже найденное.
 *
 * Память, которую ведёт агент (#969, #1137), — каталоги памяти: у пользователя (аккаунт) и у проекта
 * (в данных Buff, один на все рабочие деревья проекта). В каталоге — по файлу на запись и
 * оглавление `MEMORY.md`; записи сохраняет, меняет и убирает агент (инструменты `memory_*`) и
 * правит человек. Модель в начале чата получает только оглавление, не больше предела машины;
 * запись читает инструментом. Память аккаунта проект может у себя выключить.
 */

/** Вся память разом — в том же списке выключенного, что и отдельные файлы. */
const ALL = "*"

export interface Options {
  /** Сколько ждать, пока изменённые файлы перечитают. */
  readonly settle: Duration.Input
  /** Каталог конфигурации пользователя — общий для всех проектов. */
  readonly userDirectory: string
  /** Дом пользователя: каталог в нём самом — чат вне проекта. */
  readonly home?: string
  /** Данные Buff у пользователя: там лежит память проектов. */
  readonly dataDirectory: string
  /** Пределы оглавления сейчас: из конфигурации и от оператора машины. Не заданы — по умолчанию. */
  readonly limits?: () => BuffMemoryLimits.Limits
  /** Значение BUFF_MEMORY_OFF; не задано — из окружения. */
  readonly env?: string
  /** Своя память агента: где она (`user` / `project` / `local`) или её нет. Не задано — из реестра агентов. */
  readonly agentMemory?: (agent: string) => Effect.Effect<BuffAgentMemory.Scope | undefined>
  /** Настройки фоновых проходов. Не заданы — по умолчанию и из окружения. */
  readonly passes?: () => BuffMemoryPasses.Settings
}

export const register = Effect.fn("BuffMemory.register")(function* (ctx: Context, options: Options) {
  const discovery = yield* InstructionDiscovery.Service
  const fs = yield* FSUtil.Service
  const where = {
    user: yield* fs.resolve(options.userDirectory),
    root: yield* fs.resolve(ctx.location.project.directory),
    directory: yield* fs.resolve(ctx.location.directory),
    ...(options.home ? { home: yield* fs.resolve(options.home) } : {}),
    data: options.dataDirectory,
    canonical: yield* fs.resolve(ctx.location.project.canonical),
  }
  const places = BuffMemoryFiles.places(where)
  const dirs = BuffMemoryFiles.dirs(where)
  // Оглавления памяти — файлы, которые получает модель и которые включают и выключают.
  const noteFiles = BuffMemoryFiles.notes(places)
  const scopes: readonly BuffMemory.NoteScope[] = dirs.project ? ["account", "project"] : ["account"]
  const limits = options.limits ?? (() => BuffMemoryLimits.resolve([], sentLimits(process.env)))
  // Память аккаунта в этом проекте — в том же списке выключенного.
  const ACCOUNT_OFF = `project:${ctx.location.project.id}:account`

  // Прежние заметки (#969) переезжают в каталоги памяти; оглавления — как их получит модель.
  const legacy = BuffMemoryFiles.legacy(where)
  const index = yield* BuffMemoryIndex.make({ dirs, scopes, legacy, limits })
  const { reviewed } = index
  const refreshNotes = index.refresh

  // Что выключено — общее для всех открытых каталогов: сменилось — каждый перечитывает память.
  let changed: Effect.Effect<void> = Effect.void
  const disabled = yield* BuffDisabled.make(
    ctx.storage,
    "disabled-memory",
    Effect.suspend(() => discovery.reload().pipe(Effect.andThen(changed))),
  )
  const off = () => disabled.has(ALL)
  // Память, которую ведёт агент: включена ли, и какая (см. состояния в memory-state.ts).
  const agent = () =>
    BuffMemoryState.resolve({
      env: options.env ?? process.env[BuffMemoryState.ENV],
      switchedOff: off(),
      global: discovery.global,
      project: discovery.project,
    })
  const indexShown = (file: string) =>
    file === noteFiles.account
      ? agent().account && !disabled.has(file) && !disabled.has(ACCOUNT_OFF)
      : agent().project && !disabled.has(file)
  const indexes = new Set<string>([noteFiles.account, ...(noteFiles.project ? [noteFiles.project] : [])])
  // Выключатели прежних файлов заметок переходят на оглавления: выключенное остаётся выключенным.
  const moved = BuffMemoryFiles.rekey(disabled.ids(), [
    [legacy.account, noteFiles.account],
    [legacy.project, noteFiles.project],
  ])
  for (const file of moved.off) yield* disabled.set(file, false)
  for (const file of moved.forget) yield* disabled.set(file, true)
  const pause = yield* BuffMemoryPause.make(
    ctx,
    Effect.suspend(() => changed),
  )
  // Фоновые проходы: извлечение после хода и уборка (memory-background.ts).
  const background = yield* BuffMemoryBackground.wire(ctx, {
    dirs: [...(dirs.project ? [dirs.project] : []), dirs.account],
    settings: options.passes ?? (() => BuffMemoryPasses.settings([], process.env, sentLimits(process.env))),
    off: () => agent().off !== undefined,
    paused: (sessionID) => Effect.suspend(() => pause.state(sessionID)).pipe(Effect.map((state) => state.paused)),
    directory: where.directory,
    // Проходы видят обе памяти — те, что идут модели в этом проекте, — и называют запись номером.
    index: () =>
      Effect.promise(() => BuffMemoryTool.list(dirs, indexShown)).pipe(
        Effect.map((places) => ({
          text: BuffMemoryPassRoles.index(places),
          over: places.some((place) => reviewed(place.path).state === "over"),
          memories: places.reduce((sum, place) => sum + place.entries.length, 0),
          dirs: places.map((place) => path.dirname(place.path)),
        })),
      ),
  })
  const registration = yield* BuffMemoryRpc.register(ctx, {
    fs,
    discovery,
    places,
    dirs,
    scopes,
    noteFiles,
    disabled,
    all: ALL,
    accountOff: ACCOUNT_OFF,
    reviewed,
    refreshNotes,
    changed: Effect.suspend(() => changed),
    settle: options.settle,
    pause,
  }).pipe(Effect.orDie)
  changed = registration.events.emit("changed", {}).pipe(Effect.ignore)

  // Что из памяти получает модель: оглавление, правила, инструменты (memory-model.ts).
  yield* BuffMemoryModel.wire(ctx, {
    discovery,
    index,
    limits,
    noteFiles,
    dirs,
    shown: indexShown,
    excluded: (path) => (indexes.has(path) ? !indexShown(path) : off() || disabled.has(path)),
    off: () => agent().off !== undefined,
    pause,
    changed: Effect.suspend(() => changed),
    passChat: background.isPass,
    agentWhere: { user: where.user, data: where.data, project: where.root, canonical: where.canonical },
    ...(options.agentMemory ? { agentScopeOf: options.agentMemory } : {}),
  })
})

export const Plugin = define<
  | Config.Service
  | InstructionDiscovery.Service
  | FSUtil.Service
  | Global.Service
  | Session.Service
  | Bus.Service
  | Scope.Scope
>({
  id: "buff.memory",
  effect: Effect.fn(function* (ctx) {
    const global = yield* Global.Service
    // Пределы оглавления — из конфигурации (сменилась — память перечитывается) и от оператора машины.
    const discovery = yield* InstructionDiscovery.Service
    const loaded = yield* ConfigEntryObserver.observe(yield* Config.Service, ctx.event, discovery.reload())
    const limits = () =>
      BuffMemoryLimits.resolve(
        loaded.entries.map((entry) => (entry.type === "document" ? entry.info.memory : undefined)),
        sentLimits(process.env),
      )
    yield* register(ctx, {
      settle: "400 millis",
      userDirectory: global.config,
      home: global.home,
      dataDirectory: global.data,
      limits,
      passes: () =>
        BuffMemoryPasses.settings(
          loaded.entries.map((entry) => (entry.type === "document" ? entry.info.memory : undefined)),
          process.env,
          sentLimits(process.env),
        ),
    })
  }),
})

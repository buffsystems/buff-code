export * as BuffOffice from "./office.js"

import { existsSync } from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { Office } from "@opencode/office"
import { BuffSkill } from "@opencode/schema/buff-skill"
import type { Mcp } from "@opencode/schema/mcp"
import { AbsolutePath } from "../schema.js"
import { Skill } from "../skill.js"
import { BuffDisabled } from "./disabled.js"
import { BuffOfficeLazy } from "./office-lazy.js"

/**
 * Word, Excel и PowerPoint (#1118): у каждого приложения — встроенный навык и свой MCP-сервер.
 * Сервер — сам Buff Code (`BUFF_OFFICE_APP=<приложение>`): библиотеки для файлов Office уже в
 * бинарнике, ставить ничего не нужно ни у человека, ни в облаке. Навык учит модель, когда и как
 * звать инструменты сервера. Выключатель один — сам навык в настройках: выключенный навык
 * уходит из реестра (это делает `BuffSkillPlugin`), а его сервер — отсюда. Инструменты сервера
 * чат видит после загрузки навыка (`office-lazy.ts`).
 */

/** Команда сервера в конфигурации MCP; клиент заменяет её на сам Buff Code. */
export const SELF = "buff-office"

/** Переменная, по которой запущенный Buff Code становится MCP-сервером приложения. */
export const APP_ENV = "BUFF_OFFICE_APP"

const DISABLED_KEY = "disabled-skills"
/** Сколько ждём подключения сервера после загрузки навыка. */
const START_MS = 20_000
const START_STEP_MS = 100

export function serverConfig(app: Office.AppName): Mcp.ServerConfig {
  return { type: "local", command: [SELF, app], codemode: false }
}

/** Это встроенный сервер Office — по его команде. */
export function isOffice(config: Mcp.ServerConfig): boolean {
  return config.type === "local" && config.command[0] === SELF
}

/**
 * Как запустить сам Buff Code: собранный бинарник — сам по себе; из исходников (bun/node) —
 * интерпретатор и точка входа.
 */
export function selfCommand(
  execPath = process.execPath,
  entry = process.argv[1],
  exists: (file: string) => boolean = existsSync,
): string[] {
  const runtime = path.basename(execPath, path.extname(execPath)).toLowerCase()
  if (runtime !== "bun" && runtime !== "node" && runtime !== "nodejs") return [execPath]
  if (!entry) return [execPath]
  const script = path.resolve(entry)
  // bun читает bunfig.toml из рабочей папки, а сервер работает в папке проекта: из исходников
  // настройки пакета CLI (preload) передаются явно.
  const bunfig = path.join(path.dirname(path.dirname(script)), "bunfig.toml")
  return runtime === "bun" && exists(bunfig) ? [execPath, `--config=${bunfig}`, script] : [execPath, script]
}

/** Процесс сервера: команда и окружение, в котором Buff Code поднимет сервер приложения. */
export function spawnOf(args: readonly string[]): { command: string; args: string[]; environment: Record<string, string> } {
  const [command, ...rest] = selfCommand()
  return { command, args: rest, environment: { [APP_ENV]: args[0] ?? "" } }
}

/** Описание навыка для человека в списке навыков (у модели — своё, из SKILL.md). */
const SUMMARIES: Record<Office.AppName, string> = {
  word: "Word documents: read, create and edit with formatting kept, tracked changes and comments, check the file.",
  excel: "Excel workbooks: read, create and edit, recalculate formulas and find errors, check the file.",
  powerpoint: "PowerPoint decks: read, create and edit slides and templates, check the layout.",
}

export function summary(id: string): string | undefined {
  return Office.isApp(id) ? SUMMARIES[id] : undefined
}

export function skillInfo(app: Office.AppName): Skill.Info {
  const parts = BuffSkill.fileParts(Office.skills[app])
  return Skill.Info.make({
    id: Skill.ID.make(app),
    name: Skill.Name.make(parts.name ?? app),
    description: parts.description ?? "",
    path: AbsolutePath.make(`/builtin/office/${app}/SKILL.md`),
    content: parts.body,
  })
}

type Servers = {
  readonly get: (name: string) => Mcp.ServerConfig | undefined
  readonly set: (name: string, config: Mcp.ServerConfig) => void
  readonly remove: (name: string) => void
}

/**
 * Серверы приложений, чьи навыки включены; свой сервер человека с тем же именем главнее.
 * Возвращает приложения, у которых встал встроенный сервер.
 */
export function place(servers: Servers, off: (app: string) => boolean): Office.AppName[] {
  return Office.APPS.filter((app) => {
    const current = servers.get(app)
    if (current && !isOffice(current)) return false
    if (off(app)) servers.remove(app)
    else servers.set(app, serverConfig(app))
    return !off(app)
  })
}

export const Plugin = define({
  id: "buff.office",
  effect: Effect.fn(function* (ctx) {
    const disabled = yield* BuffDisabled.make(
      ctx.storage,
      DISABLED_KEY,
      Effect.suspend(() => ctx.mcp.reload()),
    )
    yield* ctx.skill.transform((editor) => {
      for (const app of Office.APPS) if (!editor.get(Skill.ID.make(app))) editor.add(skillInfo(app))
    })
    // Сервер приложения запускается по требованию (#1128): три процесса Buff Code в каждой открытой
    // папке ни к чему, а запуск сервера подключал её рабочее пространство до первого запроса модели.
    const wanted = new Set<string>()
    const builtin = new Set<string>()
    yield* ctx.mcp.transform((editor) => {
      builtin.clear()
      for (const app of place(editor, (app) => disabled.has(app) || !wanted.has(app))) builtin.add(app)
    })
    // Ждём, пока сервер подключится: его инструменты нужны модели уже в следующем запросе.
    const start = (app: string) =>
      Effect.gen(function* () {
        if (!Office.isApp(app) || wanted.has(app) || disabled.has(app)) return
        wanted.add(app)
        yield* ctx.mcp.reload()
        // Подключился — ещё не всё: инструменты сервера попадают в реестр чуть позже.
        for (let waited = 0; waited < START_MS; waited += START_STEP_MS) {
          const tools = (yield* ctx.tool.list()).map((tool) => tool.id)
          if (BuffOfficeLazy.started(tools, (yield* ctx.mcp.list()).data, app)) return
          yield* Effect.sleep(START_STEP_MS)
        }
      }).pipe(Effect.ignore)
    // Ленивая загрузка (#1126): инструменты приложения видит чат, загрузивший его навык.
    const lazy = BuffOfficeLazy.make()
    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.gen(function* () {
        if (event.tool !== BuffOfficeLazy.SKILL_TOOL || event.status !== "completed") return
        const id = (event.input as { id?: unknown } | null | undefined)?.id
        if (typeof id !== "string") return
        lazy.open(event.sessionID, id)
        yield* start(id)
      }),
    )
    // После перезапуска: чат, где навык уже загружен, получает сервер с первым же сообщением.
    yield* ctx.session.hook("prompt", (event) =>
      Effect.gen(function* () {
        const entries = yield* ctx.session.context({ sessionID: event.sessionID })
        for (const app of BuffOfficeLazy.loadedIn(entries)) {
          lazy.open(event.sessionID, app)
          yield* start(app)
        }
      }).pipe(Effect.ignore),
    )
    yield* ctx.session.hook("context", (event) =>
      Effect.gen(function* () {
        // Ход, продолженный без нового сообщения: сервер поднимется к следующему запросу.
        for (const app of BuffOfficeLazy.loaded(event.messages)) yield* start(app)
        for (const name of lazy.hidden(event.sessionID, Object.keys(event.tools), builtin, event.messages))
          delete event.tools[name]
      }),
    )
  }),
})

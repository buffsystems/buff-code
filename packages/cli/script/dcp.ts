import { $ } from "bun"
import { copyFile, cp, mkdir, rm } from "node:fs/promises"
import path from "node:path"

// Buff (#1127): плагин обрезки контекста (DCP) — каталог `buff-plugins/dcp/` рядом с бинарём.
// Исходники закреплены в `buff/dcp` (package.json + bun.lock). Серверная часть собирается в один
// файл: установка плагина со всеми зависимостями весит 190 МБ, а его окно для консоли opencode
// нам не нужно. Плагин под AGPL-3.0 — лежит отдельными файлами, в бинарь не вшит; что мы в нём
// меняем, перечислено в CHANGES и записано в NOTICE.md рядом со сборкой.
const root = path.resolve(import.meta.dirname, "..", "..", "..")
const project = path.join(root, "buff", "dcp")
const cache = path.resolve(import.meta.dirname, "..", ".cache", "dcp")
const PACKAGE = "@tarquinen/opencode-dcp"

// Плагин хранит настройки, журнал, свои подсказки и состояние в каталогах opencode. В сборке
// Buff Code они переезжают в каталоги Buff: иначе настройки `~/.config/buff/dcp.jsonc` никто не
// читает, а установленный у человека opencode делит с нами состояние. Каждая замена обязана
// встретиться ровно один раз — новая версия плагина с другим текстом остановит сборку.
export const CHANGES = [
  {
    what: "settings: ~/.config/buff/dcp.jsonc",
    from: 'join(process.env.XDG_CONFIG_HOME, "opencode") : join(homedir(), ".config", "opencode")',
    to: 'join(process.env.XDG_CONFIG_HOME, "buff") : join(homedir(), ".config", "buff")',
  },
  {
    what: "state: ~/.local/share/buff/storage/plugin/dcp",
    from: '  "opencode",\n  "storage",\n  "plugin",\n  "dcp"',
    to: '  "buff",\n  "storage",\n  "plugin",\n  "dcp"',
  },
  {
    what: "log: ~/.config/buff/logs/dcp",
    from: '(configHome, "opencode", "logs", "dcp")',
    to: '(configHome, "buff", "logs", "dcp")',
  },
  {
    what: "prompt overrides: ~/.config/buff/dcp-prompts",
    from: '(configHome, "opencode", "dcp-prompts")',
    to: '(configHome, "buff", "dcp-prompts")',
  },
  // Плагины получают список моделей раньше, чем на него ложится конфигурация: у модели, заданной
  // в настройках (уровни облачной машины, свой шлюз), плагин видел окно «200 тыс. по умолчанию» и
  // считал проценты порогов от него. В момент запроса список уже настоящий — окно берётся оттуда.
  // Своё окно чата (#836), если оно уже окна модели, — потолок и для плагина: от него считает
  // встроенное сжатие, и без этого оно срабатывало раньше любого порога плагина.
  // Окно модели — то, что она принимает на вход (#1142): у модели с окном 400 тыс. и входом
  // 272 тыс. пороги в процентах от 400 тыс. лежали бы выше предела входа.
  {
    what: "the model's window is read at request time and narrowed to the chat's own, so thresholds in percent follow the window in use",
    from: "state.modelContextLimit = limits.get(`${event.model.providerID}/${event.model.id}`);",
    to: "state.modelContextLimit = chatWindow(inputWindow((await ctx.model.list()).data.find((model) => model.id === event.model.id && String(model.providerID) === String(event.model.providerID))?.limit) ?? limits.get(`${event.model.providerID}/${event.model.id}`), session2.limit?.context);",
  },
  // Текстом плагин считал только результат из одного куска. Команда оболочки отдаёт два (вывод и
  // код выхода): её сообщения оставались без меток и подсказок, а сжатие и обрезка их не трогали.
  {
    what: "a tool result made of several text pieces is read as one text, in the request view",
    from: 'result?.result.type === "text" ? result.result.value : result?.result',
    to: 'result?.result.type === "text" ? result.result.value : result?.result.type === "content" ? plainText(result.result.value) ?? result.result : result?.result',
  },
  {
    what: "and in the stored history",
    from: 'return content.length === 1 && content[0]?.type === "text" ? content[0].text : structuredClone(content);',
    to: "return plainText(content) ?? structuredClone(content);",
  },
  // #1145: сжатие сохраняет сообщения человека дословно, а сообщения от имени человека, которые
  // пишет сама программа (вывод команд, отчёты помощников, смена каталога), — нет. Чтобы их
  // различить, сообщение несёт вид записи в истории Buff.
  {
    what: "a message in the plugin's view carries the kind of its history entry",
    from: 'summary: entry?.type === "compaction" && entry.status === "completed"\n  };',
    to: 'summary: entry?.type === "compaction" && entry.status === "completed",\n    buffEntry: entry?.type\n  };',
  },
  {
    what: "a compression keeps only the person's own messages word for word, each cut at the length set in Buff Code",
    from: "if (part.type === \"text\" && typeof part.text === \"string\" && part.text.trim()) {\n        userTexts.push(part.text);",
    to: "if (part.type === \"text\" && typeof part.text === \"string\" && part.text.trim()) {\n        const kept = verbatimUserText(message.info.buffEntry, part.text, buffUserMessageTokens);\n        if (kept !== undefined) userTexts.push(kept);",
  },
  {
    what: "and the length comes with the plugin's options",
    from: "  const config = getConfig({ directory: ctx.location.directory, client: warnings });",
    to: "  const config = getConfig({ directory: ctx.location.directory, client: warnings });\n  buffUserMessageTokens = userMessageTokens(ctx.options);",
  },
] as const

/** Длина дословно сохраняемого сообщения человека по умолчанию, в токенах (#1145). */
const USER_MESSAGE_TOKENS = 2000

/** Длина из параметров плагина (их передаёт ядро из настроек Buff Code). Вписывается в сборку. */
export function userMessageTokens(options: unknown): number {
  const value = (options as { userMessageTokens?: unknown } | undefined)?.userMessageTokens
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : USER_MESSAGE_TOKENS
}

/**
 * Что сжатие сохранит из сообщения дословно: только сообщение самого человека, обрезанное до
 * `tokens` (около четырёх знаков на токен). Вписывается в сборку.
 */
export function verbatimUserText(entry: unknown, text: string, tokens: number): string | undefined {
  if (entry !== "user") return undefined
  const limit = Math.floor(tokens * 4)
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n[the rest of this message was cut when the history was compressed]`
}

/**
 * Результат инструмента из одних текстовых кусков — одним текстом, как его получает модель
 * (куски соединяет перевод строки). Функция вписывается в сборку плагина как есть.
 */
export function plainText(parts: unknown): string | undefined {
  if (!Array.isArray(parts) || parts.length === 0) return undefined
  if (!parts.every((part) => part?.type === "text" && typeof part.text === "string")) return undefined
  return parts.map((part) => part.text).join("\n")
}

/** Окно, от которого плагин считает пороги: окно модели, суженное окном чата. Вписывается в сборку. */
export function chatWindow(model: number | undefined, chat: number | undefined): number | undefined {
  if (!model || !chat || chat <= 0) return model
  return Math.min(model, chat)
}

/** Окно, которое модель принимает на вход: её вход, если он уже окна. Вписывается в сборку. */
export function inputWindow(limit: { context?: number; input?: number } | undefined): number | undefined {
  if (!limit?.context) return undefined
  return limit.input && limit.input > 0 ? Math.min(limit.context, limit.input) : limit.context
}

export function adapt(source: string): string {
  const adapted = CHANGES.reduce((text, change) => {
    const found = text.split(change.from).length - 1
    if (found !== 1) throw new Error(`dcp: замена «${change.what}» найдена ${found} раз, а нужна ровно одна`)
    return text.replace(change.from, () => change.to)
  }, source)
  return [adapted, ...INLINED.map((inlined) => inlined.toString()), `const USER_MESSAGE_TOKENS = ${USER_MESSAGE_TOKENS};`, "let buffUserMessageTokens = USER_MESSAGE_TOKENS;", ""].join("\n")
}

/** Функции, которые вписываются в сборку как есть. */
const INLINED = [plainText, chatWindow, inputWindow, userMessageTokens, verbatimUserText]

export function notice(version: string): string {
  return [
    "# Dynamic Context Pruning for Buff Code",
    "",
    `This folder is a build of ${PACKAGE} ${version}`,
    "(https://github.com/Opencode-DCP/opencode-dynamic-context-pruning), licensed under AGPL-3.0-or-later; see LICENSE.",
    "It is a separate program that Buff Code loads as a plugin.",
    "",
    "Changes made by Buff Code: the plugin's server entry is bundled into one file together with its",
    "dependencies, its global folders are renamed from opencode to buff, the window in use is read when",
    "a request is made, and a tool result of several text pieces is read as one text:",
    "",
    ...CHANGES.map((change) => `- ${change.what}`),
    "",
    "The exact build steps and replacements are in packages/cli/script/dcp.ts of the Buff Code sources",
    "(https://github.com/buffsystems/buff-code); the pinned upstream version is in buff/dcp.",
    "",
  ].join("\n")
}

async function sources() {
  const pinned = (await Bun.file(path.join(project, "package.json")).json()).dependencies[PACKAGE] as string
  const directory = path.join(cache, pinned)
  const installed = path.join(directory, "node_modules", PACKAGE)
  if (!(await Bun.file(path.join(installed, "package.json")).exists())) {
    await mkdir(directory, { recursive: true })
    for (const file of ["package.json", "bun.lock"])
      await copyFile(path.join(project, file), path.join(directory, file))
    await $`bun install --frozen-lockfile --production --ignore-scripts`.cwd(directory).quiet()
  }
  const version = (await Bun.file(path.join(installed, "package.json")).json()).version as string
  if (version !== pinned) throw new Error(`dcp: установлена версия ${version}, а закреплена ${pinned}`)
  return { directory, installed, version }
}

/**
 * Сборщик вписывает в код каталог машины сборки (`__dirname` модуля счётчика токенов, по нему тот
 * ищет свой wasm). На машине человека такого каталога нет — ищем рядом с собранным файлом.
 */
export function relocate(bundle: string, directory: string) {
  const baked = new RegExp(`var __dirname = "${directory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^"]*";`, "g")
  const result = bundle.replace(baked, "var __dirname = import.meta.dirname;")
  if (result.includes(directory)) throw new Error(`dcp: в сборке остался каталог машины сборки ${directory}`)
  return result
}

async function build() {
  const { directory, installed, version } = await sources()
  // Готовая сборка годится, пока не менялись замены: каталог назван по их отпечатку.
  const output = path.join(
    directory,
    `out-${Bun.hash(JSON.stringify(CHANGES) + INLINED.map(String).join("") + USER_MESSAGE_TOKENS).toString(16)}`,
  )
  if (await Bun.file(path.join(output, "NOTICE.md")).exists()) return output
  await rm(output, { recursive: true, force: true })
  // Изменённый вход лежит рядом с оригиналом, чтобы сборщик нашёл зависимости плагина.
  const entry = path.join(installed, "dist", "index.buff.js")
  await Bun.write(entry, adapt(await Bun.file(path.join(installed, "dist", "index.js")).text()))
  const result = await Bun.build({ entrypoints: [entry], target: "bun", outdir: output, naming: "server.js" })
  if (!result.success) throw new AggregateError(result.logs, "dcp: сборка плагина не удалась")
  const server = path.join(output, "server.js")
  await Bun.write(server, relocate(await Bun.file(server).text(), directory))
  // Счётчик токенов ищет свой wasm рядом с собой.
  await copyFile(
    path.join(directory, "node_modules", "tiktoken", "lite", "tiktoken_bg.wasm"),
    path.join(output, "tiktoken_bg.wasm"),
  )
  await copyFile(path.join(installed, "LICENSE"), path.join(output, "LICENSE"))
  await Bun.write(
    path.join(output, "package.json"),
    JSON.stringify(
      {
        name: "buff-dcp",
        version,
        type: "module",
        license: "AGPL-3.0-or-later",
        exports: { "./server": "./server.js" },
      },
      null,
      2,
    ) + "\n",
  )
  await Bun.write(path.join(output, "NOTICE.md"), notice(version))
  return output
}

/** Кладёт собранный плагин в `<bin>/buff-plugins/dcp`; сборка одна на все цели — в ней нет родного кода. */
export async function bundleDcp(bin: string) {
  const destination = path.join(bin, "buff-plugins", "dcp")
  await rm(destination, { recursive: true, force: true })
  await mkdir(path.dirname(destination), { recursive: true })
  await cp(await build(), destination, { recursive: true })
}

if (import.meta.main) {
  const bin = process.argv[2]
  if (!bin) throw new Error("usage: bun run script/dcp.ts <bin directory>")
  await bundleDcp(path.resolve(bin))
  console.log(path.join(path.resolve(bin), "buff-plugins", "dcp"))
}

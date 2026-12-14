export * as BuffBrand from "./brand.js"

import { BuffRunnerMode } from "./runner.js"

/** Как Buff Code называет себя провайдерам моделей: адрес и имя приложения в заголовках запроса. */
export const ATTRIBUTION = { referer: "https://buff.systems/", title: "Buff Code", source: "buff-code" } as const

/** В закрытом контуре каталог моделей берётся из вшитого снимка, без хождения наружу. */
export const OFFLINE_MODEL_CATALOG = true

/**
 * Чего нет ни у разработчика, ни у раннера: облачные веб-поиски апстрима, которым нужен ключ, и
 * его встроенные навыки — справка по OpenCode и отчёт об ошибке в его GitHub (#445, у раннера —
 * #623). Exa и Parallel ищут без ключа и у разработчика есть (#956): без них инструмент websearch
 * падал на каждом вызове, а запрос уходит к ним лишь после согласия человека.
 */
const UPSTREAM_CUT = new Set([
  "opencode.websearch.firecrawl",
  "opencode.websearch.tavily",
  "opencode.websearch.tinyfish",
  "opencode.skill",
])

/**
 * Раннер пайплайна (#439): модель ему называет конфигурация прогона — OpenRouter или
 * арендованный стенд — так что каталог и провайдеры из конфига нужны. Вход разработчика и
 * выбор контекста ему не нужны: контекст пришёл окружением. Правка MCP-серверов, навыков,
 * команд, субагентов и памяти из интерфейса (#444–#446) — тоже: интерфейса у раннера нет.
 * Хуки (#446) раннеру не даны: подтвердить хук проекта там некому. Предпросмотр отката (#449) —
 * и отметки сессий (#452) — тоже часть интерфейса.
 */
const RUNNER_CUT = new Set([
  "buff.login",
  // #966: личный аккаунт — тоже вход человека; раннеру модель называет конфигурация прогона.
  "buff.account",
  "buff.context",
  "buff.mcp",
  "buff.skill",
  "buff.custom",
  "buff.memory",
  "buff.hook",
  "buff.turn",
  "buff.session-marks",
  "buff.search",
  // #1122: выгрузка чата файлом — человек в интерфейсе.
  "buff.export",
  "buff.git",
  "buff.snapshot-git",
  "buff.background",
  "buff.trust",
  "buff.automation",
  "buff.workflow",
  "buff.todo",
  "buff.plan",
  "buff.goal",
  "buff.side",
  // #973: импорт переписок — работа человека в интерфейсе.
  "buff.chatImport",
  // #1138: перенос настроек Claude Code и Codex — тоже работа человека в интерфейсе.
  "buff.harnessImport",
  // #956: облачный поиск — согласие человека, а у раннера спросить некого; websearch он запрещает.
  "opencode.websearch.exa",
  "opencode.websearch.parallel",
])

/**
 * Провайдерские плагины апстрима у раннера (#377): модель ему называет конфигурация прогона,
 * поэтому из них остаётся лишь инфраструктура — dynamic грузит SDK объявленного провайдера,
 * prompt-cache-key отвечает за кэш запросов. У разработчика (#562) — все.
 */
const RUNNER_PROVIDERS = new Set(["opencode.provider.dynamic", "opencode.provider.prompt-cache-key"])

/**
 * Облачная машина (#1006) живёт в дата-центре установки: Exa и Parallel режут такие адреса
 * (Cloudflare 403). Там ищет SearXNG установки (`buff.websearch.searxng`).
 */
const CLOUD_CUT = new Set(["opencode.websearch.exa", "opencode.websearch.parallel"])

export function kept(plugin: { id: string }, runner: boolean, cloud = false): boolean {
  if (UPSTREAM_CUT.has(plugin.id)) return false
  if (cloud && CLOUD_CUT.has(plugin.id)) return false
  if (runner && plugin.id.startsWith("opencode.provider.") && !RUNNER_PROVIDERS.has(plugin.id)) return false
  return !runner || !RUNNER_CUT.has(plugin.id)
}

export function keepPlugin(plugin: { id: string }): boolean {
  return kept(plugin, BuffRunnerMode.active(), process.env.BUFF_CLOUD === "1")
}

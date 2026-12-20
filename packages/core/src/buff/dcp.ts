export * as BuffDcp from "./dcp.js"

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "path"

/**
 * Обрезка контекста во всех чатах (#1127). Длинная история роняет качество ответов и поднимает
 * стоимость, поэтому плагин обрезки (DCP) — часть сборки: она кладёт его в каталог
 * `buff-plugins/dcp` рядом с бинарём (консоль, архив выпуска, ресурсы окна, образ облачной
 * машины), а ядро подключает его само, первым в списке — строка `-<путь>` в `plugins` его снимает.
 * Плагин лежит отдельными файлами: его лицензия — AGPL, в бинарь он не вшит.
 */

export const SETTINGS_FILE = "dcp.jsonc"

export function bundledPath(execPath: string): string {
  return path.join(path.dirname(execPath), "buff-plugins", "dcp")
}

/** Каталог плагина: рядом с бинарём; запуск из исходников называет его в `BUFF_DCP_PLUGIN`. */
export function locate(input: {
  execPath: string
  env: Record<string, string | undefined>
  exists: (file: string) => boolean
}): string | undefined {
  const candidate = input.env.BUFF_DCP_PLUGIN || bundledPath(input.execPath)
  return input.exists(candidate) ? candidate : undefined
}

export function current(): string | undefined {
  return locate({ execPath: process.execPath, env: process.env, exists: existsSync })
}

type Add = { readonly type: "add"; readonly target: string; readonly options: Record<string, unknown> }

/**
 * Плагин из сборки уступает объявленному в конфигурации: две копии обрезали бы историю дважды.
 * Параметры — из настроек Buff Code (#1145: длина сообщения человека, сохраняемого дословно).
 */
export function withBundled<Operation extends { readonly type: string; readonly target: string }>(
  operations: readonly Operation[],
  bundled: string | undefined,
  options: Record<string, unknown> = {},
) {
  if (!bundled) return [...operations]
  if (operations.some((operation) => operation.type === "add" && operation.target.includes("opencode-dcp")))
    return [...operations]
  return [{ type: "add", target: bundled, options } satisfies Add, ...operations]
}

/**
 * Настройки по умолчанию (#1142): плагин поджимает историю между 60% и 75% окна модели, молча и
 * без вопросов; выше 90% сжатие принудительное. Прежние 20–50% (#248) начинали сжимать, когда
 * окно ещё почти пустое. Проценты плагин считает от окна той модели, которой идёт чат.
 * Сообщения человека сжатие сохраняет дословно (#1145): задачи, поставленные одна за другой, не
 * теряются в пересказе.
 */
export function defaultSettings(): string {
  return settings("60%", "75%", { protectUserMessages: true })
}

/** Что мы записывали по умолчанию раньше: такой файл не правка человека, его можно обновить. */
export const EARLIER_DEFAULTS: readonly string[] = [settings("20%", "50%"), settings("60%", "75%")]

function settings(minContextLimit: string, maxContextLimit: string, extra: Record<string, unknown> = {}): string {
  return (
    JSON.stringify(
      {
        enabled: true,
        autoUpdate: false,
        pruneNotification: "off",
        // Команды плагина и их вывод — только на английском: в список команд не попадают.
        commands: { enabled: false },
        compress: {
          mode: "range",
          permission: "allow",
          summaryBuffer: true,
          maxContextLimit,
          minContextLimit,
          ...extra,
        },
        strategies: {
          deduplication: { enabled: true },
          purgeErrors: { enabled: true, turns: 4 },
        },
      },
      null,
      2,
    ) + "\n"
  )
}

/**
 * Встроенное сжатие (пересказ истории) при плагине в сборке — страховка выше него: на 90% окна
 * (#1142). Без плагина порог прежний; `compaction.percent` в настройках его меняет.
 */
export function backstopPercent(bundled: string | undefined): number | undefined {
  return bundled ? 90 : undefined
}

/**
 * Пишет настройки, если файла ещё нет или в нём наши прежние значения по умолчанию: правки
 * человека и файл облачной машины не трогает.
 */
export function ensureSettings(configDirectory: string): boolean {
  const file = path.join(configDirectory, SETTINGS_FILE)
  if (existsSync(file) && !EARLIER_DEFAULTS.includes(readFileSync(file, "utf8"))) return false
  mkdirSync(configDirectory, { recursive: true })
  writeFileSync(file, defaultSettings())
  return true
}

/**
 * Номер сообщения или напоминание плагина, которые модель переписала в конец ответа (#1161).
 * Плагин метит каждое сообщение истории номером (`@4@`, `@b1@`, `@blocked@`, с меткой важности
 * `[high]`) или старой меткой `<dcp-message-id>`; модель, видя, что так кончаются все её прошлые
 * ответы, дописывает следующий номер и в новый. Плагин снимает это эхо только у ответов API
 * Responses — у моделей через chat completions оно сохранялось и показывалось в чате.
 * То же выражение, что у плагина (`ECHOED_TAIL_REGEX`): трогается только хвост ответа.
 */
const ECHOED_TAIL =
  /(?:@(?:[1-9]\d*|b[1-9]\d*|blocked)@(?:[ \t]+\[(?:low|medium|high)\])?|<dcp-message-id[^>]*>[^<]*<\/dcp-message-id>|<dcp-system-reminder>(?:(?!<\/dcp-system-reminder>)[\s\S])*<\/dcp-system-reminder>)$/i

export function withoutEchoedTags(text: string): string {
  let rest = text.trimEnd()
  if (!ECHOED_TAIL.test(rest)) return text
  while (ECHOED_TAIL.test(rest)) rest = rest.replace(ECHOED_TAIL, "").trimEnd()
  return rest
}

export * as BuffDcp from "./dcp.js"

import { existsSync, mkdirSync, writeFileSync } from "node:fs"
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

/** Плагин из сборки уступает объявленному в конфигурации: две копии обрезали бы историю дважды. */
export function withBundled<Operation extends { readonly type: string; readonly target: string }>(
  operations: readonly Operation[],
  bundled: string | undefined,
) {
  if (!bundled) return [...operations]
  if (operations.some((operation) => operation.type === "add" && operation.target.includes("opencode-dcp")))
    return [...operations]
  return [{ type: "add", target: bundled, options: {} } satisfies Add, ...operations]
}

/**
 * Настройки по умолчанию — политика облачной машины (#248): плагин поджимает историю между 20% и
 * 50% окна модели, молча и без вопросов; встроенное сжатие остаётся страховкой выше. Проценты
 * плагин считает от окна той модели, которой идёт чат.
 */
export function defaultSettings(): string {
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
          maxContextLimit: "50%",
          minContextLimit: "20%",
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
 * Встроенное сжатие (пересказ истории) при плагине в сборке — страховка выше него: на 60% окна,
 * как на облачной машине (#248). Без плагина порог прежний; `compaction.percent` в настройках его меняет.
 */
export function backstopPercent(bundled: string | undefined): number | undefined {
  return bundled ? 60 : undefined
}

/** Пишет настройки, только если файла ещё нет: правки человека и файл облачной машины не трогает. */
export function ensureSettings(configDirectory: string): boolean {
  const file = path.join(configDirectory, SETTINGS_FILE)
  if (existsSync(file)) return false
  mkdirSync(configDirectory, { recursive: true })
  writeFileSync(file, defaultSettings())
  return true
}

export * as BuffPluginsStage from "./plugins"

import { stageDirectory } from "./stage-directory"

/**
 * Плагины сборки (#1127): каталог `buff-plugins/` рядом с копией консоли в профиле. Без него ядро
 * не находит плагин обрезки контекста, и чат растёт до штатного сжатия (#1142).
 */

export const NAME = "buff-plugins"

export function stage(cli: string, directory: string): Promise<void> {
  return stageDirectory(cli, directory, NAME)
}

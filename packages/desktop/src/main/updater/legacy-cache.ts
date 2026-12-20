import path from "node:path"

/**
 * Buff (#1176): папка загрузок обновлений под именем от opencode.
 * Обновление называет её по имени пакета; раньше это было имя из исходников, и рядом с данными
 * пользователя лежала «@opencodedesktop-updater». Теперь у пакета своё имя, новая папка создаётся
 * сама, а прежняя остаётся лежать с последним скачанным установщиком — её место здесь.
 */
const LEGACY_NAME = "@opencodedesktop-updater"

export function legacyUpdaterCache(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string | undefined {
  const join = platform === "win32" ? path.win32.join : path.posix.join
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), LEGACY_NAME)
  if (platform === "darwin") return join(home, "Library", "Caches", LEGACY_NAME)
  if (platform === "linux") return join(env.XDG_CACHE_HOME || join(home, ".cache"), LEGACY_NAME)
  return undefined
}

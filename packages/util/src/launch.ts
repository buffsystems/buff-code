// Buff (#1174): запуск программы, которую человек поставил сам (`claude`), одинаково на macOS,
// Windows и Linux. На Windows программа из npm — обёртка `.cmd`: её запускает только cmd.exe, и
// аргументы с кавычками и пробелами надо экранировать по его правилам — это делает cross-spawn.
// Окно консоли при запуске не показывается.
import launch from "cross-spawn"
import { exec, type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptions } from "node:child_process"

/** Запустить с тремя каналами: ввод, вывод, ошибки. */
export function start(
  bin: string,
  args: readonly string[],
  options: SpawnOptions = {},
): ChildProcessWithoutNullStreams {
  return launch(bin, [...args], {
    windowsHide: true,
    ...options,
    stdio: ["pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams
}

/**
 * Остановить процесс со всем, что он запустил. На Windows за обёрткой `.cmd` стоит сама
 * программа: без дерева она пережила бы обёртку и осталась работать.
 */
export function stopTree(
  child: Pick<ChildProcess, "pid" | "kill">,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== "win32" || !child.pid) return void child.kill()
  exec(`taskkill /pid ${child.pid} /T /F`, { windowsHide: true }, () => undefined)
}

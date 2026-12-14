export * as BuffGitStage from "./git"

import { stageDirectory } from "./stage-directory"

/** Встроенный git (#495): каталог `buff-git/` рядом с копией консоли в профиле. */

export const NAME = "buff-git"

export function stage(cli: string, directory: string): Promise<void> {
  return stageDirectory(cli, directory, NAME)
}

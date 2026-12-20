export * as BuffChildEnv from "./child-env.js"

import { BuffEnv } from "@opencode/schema/buff-env"

type Host = Readonly<Record<string, string | undefined>>

/**
 * Окружение процессов, которые запускает человек или модель (#1176). Апстримных OPENCODE_* они не
 * видят (правило — `BuffEnv.child`): ни двойников BUFF_X, ни служебных переменных самого Buff Code.
 * Свои процессы — служба, демон терминалов — сюда не относятся и получают окружение целиком.
 */

/** Команда инструмента shell и терминал. */
export function terminal(host: Host): Record<string, string | undefined> {
  return { ...BuffEnv.child(host), TERM: "xterm-256color", BUFF_TERMINAL: "1" }
}

/**
 * Сценарий запуска рабочего дерева; окружение хоста подмешивает запускающий. Прежние имена
 * OPENCODE_WORKTREE_* оставлены: на них написаны сценарии, которые у людей уже есть.
 */
export function worktree(host: Host, base: string, directory: string): Record<string, string | undefined> {
  return {
    ...BuffEnv.unset(host),
    BUFF_WORKTREE_BASE: base,
    BUFF_WORKTREE_PATH: directory,
    OPENCODE_WORKTREE_BASE: base,
    OPENCODE_WORKTREE_PATH: directory,
  }
}

/**
 * Сервер MCP; окружение хоста подмешивает запускающий. Объявленное в настройках сервера доходит
 * как есть. `own` — сам Buff Code в роли сервера: ему окружение нужно целиком.
 */
export function mcp(host: Host, declared: Readonly<Record<string, string>>, own: boolean) {
  const hidden: Record<string, string | undefined> = own ? {} : BuffEnv.unset(host)
  return { ...hidden, ...declared }
}

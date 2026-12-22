export * as BuffEnv from "./buff-env.js"

/**
 * Переменные окружения Buff Code под своими именами (#510): BUFF_X — то же, что апстримная
 * OPENCODE_X (BUFF_CONFIG_DIR, BUFF_DISABLE_AUTOUPDATE, BUFF_CONFIG_CONTENT, …). Ядро читает
 * апстримные имена, поэтому при запуске свои переносятся в них; заданы обе — побеждает своя.
 * Апстримные имена по-прежнему работают.
 */

/** Переменные самого Buff Code — у апстрима двойников нет, переносить их некуда. */
const OWN = new Set([
  "BUFF_ACCOUNT_HOST",
  "BUFF_ACCOUNT_WEB",
  "BUFF_APP_DIR",
  "BUFF_BINARY",
  "BUFF_CARDS",
  "BUFF_CONNECTOR_URL",
  "BUFF_FRAME",
  "BUFF_HOOK_EVENT",
  "BUFF_HOOK_ID",
  "BUFF_INSTALL_SCRIPT",
  "BUFF_MANAGED_PERMISSIONS",
  "BUFF_PRODUCT",
  "BUFF_PROVIDER",
  "BUFF_RUNNER",
  "BUFF_SSH_ASKPASS_PORT",
  "BUFF_SSH_ASKPASS_TOKEN",
  "BUFF_UPDATE_API",
])

/** Апстримные двойники своих переменных, которые надо выставить. */
export function aliases(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || !name.startsWith("BUFF_") || OWN.has(name)) continue
    out[`OPENCODE_${name.slice("BUFF_".length)}`] = value
  }
  return out
}

const UPSTREAM = "OPENCODE_"

function upstream(name: string): boolean {
  return name.toUpperCase().startsWith(UPSTREAM)
}

/**
 * Окружение процесса, который запускает человек или модель (#1176): команда, терминал, сервер MCP,
 * сценарий рабочего дерева. Апстримные имена — двойники BUFF_X и служебные переменные самого
 * Buff Code — ему не передаются. Своим процессам (служба, демон терминалов) окружение идёт целиком.
 */
export function child<V>(env: Readonly<Record<string, V>>): Record<string, V> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !upstream(name)))
}

/** То же для запуска, где окружение хоста подмешивает сам запускающий: имена с пустым значением. */
export function unset(env: Readonly<Record<string, unknown>>): Record<string, undefined> {
  return Object.fromEntries(
    Object.keys(env)
      .filter(upstream)
      .map((name) => [name, undefined]),
  )
}

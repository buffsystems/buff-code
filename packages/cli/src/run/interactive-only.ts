import { t } from "../buff/locale"

/**
 * Команды, которые открывают экран в окне или консоли (#1137): в разовом запуске (`buff run`)
 * показать его некому, а отдать такую строку модели как просьбу — значит получить выдумку.
 */
const SCREENS = new Set(["memory"])

/** Имя команды-экрана, если сообщение — она и есть (`/memory`, с доводами или без). */
export function interactiveOnly(message: string): string | undefined {
  const name = /^\/([a-z][\w-]*)(\s|$)/i.exec(message.trim())?.[1]?.toLowerCase()
  return name && SCREENS.has(name) ? name : undefined
}

export const unavailable = (command: string) =>
  t("/{command} isn't available in a one-off run: it opens a screen. Start Buff Code and type /{command} there.", {
    command,
  })

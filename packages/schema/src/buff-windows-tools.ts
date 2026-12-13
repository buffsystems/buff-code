export * as BuffWindowsTools from "./buff-windows-tools.js"

import { Schema } from "effect"
import { define } from "./rpc.js"
import type { BuffI18n } from "./buff-i18n.js"

/**
 * Инструменты командной строки для Windows (#1135): bash с утилитами и git, Python, jq и zip,
 * которые Buff Code один раз скачивает в свою папку, если своих у человека нет. Состояние отдаёт
 * ядро (rpc `buff.windows-tools`, событие `changed` — с самим состоянием), слова — здесь, общие
 * для окна и консоли.
 */

export const PARTS = ["git", "python", "utils"] as const

export const Part = Schema.Struct({
  name: Schema.Literals(PARTS),
  /** Чьё идёт в дело: своё человека, наше готовое или наше ещё не готово. */
  source: Schema.Literals(["user", "ours", "missing"]),
})
export type Part = typeof Part.Type

export const Status = Schema.Struct({
  /**
   * off — набор не для этой сборки (не Windows); ready — всё нужное есть; downloading,
   * unpacking — идёт установка; failed — не вышло, повтор сам; removed — человек убрал набор.
   */
  state: Schema.Literals(["off", "ready", "downloading", "unpacking", "failed", "removed"]),
  parts: Schema.Array(Part),
  /** Скачано и всего — по всем нужным частям, в байтах. */
  received: Schema.optional(Schema.Number),
  total: Schema.optional(Schema.Number),
  /** Почему не вышло. */
  reason: Schema.optional(Schema.Literals(["network", "checksum", "locked", "archive", "other"])),
})
export type Status = typeof Status.Type

const portable = Schema.toStandardSchemaV1

export const Rpc = define({
  id: "buff.windows-tools",
  methods: {
    status: { input: portable(Schema.Undefined), output: portable(Status), errors: {} },
    /** Скачать заново: и после сбоя, и после «Удалить». */
    install: { input: portable(Schema.Undefined), output: portable(Status), errors: {} },
    /** Убрать наш набор; сам он больше не качается, пока человек не скажет «Скачать заново». */
    remove: { input: portable(Schema.Undefined), output: portable(Status), errors: {} },
  },
  events: {
    changed: { schema: portable(Status) },
  },
})

/** Сколько скачано, в процентах; неизвестно — undefined. */
export function percent(status: Status) {
  if (!status.total || status.received === undefined) return undefined
  return Math.min(100, Math.floor((status.received / status.total) * 100))
}

/** Полоса над полем ввода: идёт установка или она не удалась; иначе — ничего. */
export function notice(status: Status, t: BuffI18n.T): { tone: "info" | "warning"; text: string } | undefined {
  if (status.state === "downloading")
    return {
      tone: "info",
      text:
        percent(status) === undefined
          ? t(
              "Getting tools ready for the model's commands: bash, Python, jq, zip. Until then commands run in PowerShell.",
            )
          : t(
              "Getting tools ready for the model's commands: bash, Python, jq, zip ({percent}%). Until then commands run in PowerShell.",
              { percent: percent(status) ?? 0 },
            ),
    }
  if (status.state === "unpacking") return { tone: "info", text: t("Unpacking tools for the model's commands…") }
  if (status.state === "failed") return { tone: "warning", text: failure(status, t) }
  return undefined
}

function failure(status: Status, t: BuffI18n.T) {
  if (status.reason === "network")
    return t(
      "Could not download tools for commands (bash, Python): no connection to buff.systems. Commands run in PowerShell for now; Buff Code will try again by itself.",
    )
  if (status.reason === "checksum" || status.reason === "archive")
    return t(
      "The downloaded tools for commands were damaged and have been discarded. Buff Code will download them again by itself.",
    )
  if (status.reason === "locked")
    return t(
      "Another program, often an antivirus, is holding the files of the tools for commands. Buff Code will try again shortly.",
    )
  return t("Could not install tools for commands (bash, Python). Buff Code will try again by itself.")
}

/** Строка в настройках: что сейчас с набором. */
export function summary(status: Status, t: BuffI18n.T) {
  if (status.state === "downloading") return t("Downloading… {percent}%", { percent: percent(status) ?? 0 })
  if (status.state === "unpacking") return t("Unpacking…")
  if (status.state === "failed") return failure(status, t)
  if (status.state === "removed") return t("Removed. Commands use what is installed on this computer.")
  if (status.parts.every((part) => part.source === "user")) return t("Not needed: your own tools are used.")
  return t("Installed.")
}

/**
 * Консоли — уведомление о переходе: началась загрузка (один раз) или она не удалась (один раз на
 * причину). Ход в процентах консоль не показывает — это полоса окна.
 */
export function announce(previous: Status | undefined, next: Status, t: BuffI18n.T) {
  const busy = (status: Status | undefined) => status?.state === "downloading" || status?.state === "unpacking"
  if (next.state === "downloading" && !busy(previous))
    return { variant: "info" as const, message: notice({ ...next, received: undefined }, t)!.text }
  if (next.state === "failed" && (previous?.state !== "failed" || previous.reason !== next.reason))
    return { variant: "warning" as const, message: failure(next, t) }
  return undefined
}

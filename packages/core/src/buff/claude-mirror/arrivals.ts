// Buff (autonomous-dev/cloud-front#1254): новые диалоги Claude Code — чатами Buff Code, без импорта.
//
// Человек начал диалог в Claude Code — в известном проекте или в новой папке — и после первого
// сообщения видит его здесь. Приносится только начатое после `since`: старое он уже видел в
// предложении импорта и мог не взять намеренно. Не приносится и то, что уже приносили (чат могли
// удалить), что ведёт сам Buff Code, и разовые запуски из скриптов (`claude -p`).
export * as ClaudeMirrorArrivals from "./arrivals.js"

import { stat } from "node:fs/promises"
import { HarnessChatsClaudeCode } from "../harness-import/chats/index.js"

export interface Deps {
  /** С какого времени диалоги приносятся; нет — человек на это не соглашался. */
  readonly since: () => number | undefined
  /** Диалог уже приносили. */
  readonly known: (dialog: string) => boolean
  /** Диалог ведёт сам Buff Code. */
  readonly own: (dialog: string) => Promise<boolean>
  readonly bring: (dialog: string) => Promise<void>
}

/** Насколько время файла может отставать от часов: ядро и файловая система его округляют. */
const FILE_TIME_MS = 2_000

/** Запуск без человека: `claude -p` и программы на его SDK. */
const unattended = (entrypoint: string | undefined) => entrypoint?.startsWith("sdk-") === true

export function make(deps: Deps) {
  /** Диалоги, о которых уже решено «нет»: их файлы больше не читаются. */
  const passed = new Set<string>()
  const wanted = async (dialog: string, file: string): Promise<boolean> => {
    const since = deps.since()
    if (since === undefined || passed.has(dialog) || deps.known(dialog)) return false
    const size = await stat(file).catch(() => undefined)
    if (!size?.size) return false
    const no = () => {
      passed.add(dialog)
      return false
    }
    // Файл не менялся с тех пор: читать его незачем. Но это не «нет»: диалог мог быть открыт раньше,
    // а первое сообщение в нём — ещё впереди.
    if (size.mtimeMs < since - FILE_TIME_MS) return false
    const peek = await HarnessChatsClaudeCode.peek(file).catch(() => undefined)
    // Диалог открыт, а не написано ещё ничего: решится, когда напишут.
    if (!peek || peek.silent || peek.created === undefined) return false
    if (peek.created < since || unattended(peek.entrypoint)) return no()
    return (await deps.own(dialog)) ? no() : true
  }
  let queue: Promise<unknown> = Promise.resolve()
  /** Посмотреть на диалоги `files` (номер → файл) и принести новые; просмотры идут по очереди. */
  return (files: Iterable<readonly [string, string]>): Promise<void> => {
    const next = queue.then(async () => {
      // Не принёсся один — остальные приносятся; этот — при следующей записи в его файл.
      for (const [dialog, file] of files)
        if (await wanted(dialog, file)) await deps.bring(dialog).catch(() => undefined)
    })
    queue = next.catch(() => undefined)
    return next
  }
}

// Buff (#1138): фоновый перенос чатов. Чат за чатом: перевод файла (`ConvertChat`) → чат Buff Code
// (`SessionTransfer.import`) → запись в журнал. Ход сохраняется по пути, так что окно, консоль и
// телефон видят «N из M», а прерванный перенос оставляет всё, что уже пришло; повтор пропускает
// пришедшие чаты по журналу. Чат, который не перевести, называется в итоге с причиной.
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import type { SessionTransfer } from "@opencode/schema/session-transfer"
import { ChatUnreadable, type ConvertChat } from "./chat-seam.js"
import { baseName } from "./homes.js"
import * as Ledger from "./ledger.js"
import type { Action } from "./model.js"

type Chat = Extract<Action, { do: "chat" }>
type Job = BuffHarnessImport.Chats

export interface Deps {
  convert: ConvertChat
  importSession(data: SessionTransfer.Data): Promise<string>
  /** Данные Buff Code: там журнал. */
  data: string
  home: string
  t(text: string, params?: Record<string, string | number>): string
  now(): number
  /** Ход переноса изменился. */
  save(job: Job): void
}

export function fresh(
  id: string,
  total: number,
  before: { already: number; skipped: BuffHarnessImport.Skip[] },
  now: number,
): Job {
  return {
    id,
    state: "running",
    total,
    done: 0,
    moved: 0,
    already: before.already,
    skipped: [...before.skipped],
    started: now,
  }
}

export async function runChats(deps: Deps, start: Job, chats: readonly Chat[]): Promise<Job> {
  let job = start
  let lastSave = 0
  const save = (next: Partial<Job>, force = false) => {
    job = { ...job, ...next }
    if (force || deps.now() - lastSave > 500) {
      lastSave = deps.now()
      deps.save(job)
    }
  }
  try {
    const known = (await Ledger.read(deps.data)).chats
    for (const chat of chats) {
      const key = Ledger.chatKey(chat.ref)
      const where = chat.directory === deps.home ? deps.t("Outside projects") : baseName(chat.directory)
      const name = `${where} · ${chat.ref.title || deps.t("untitled chat")}`
      try {
        if (known[key]) {
          save({ done: job.done + 1, already: job.already + 1 })
          continue
        }
        const data = await deps.convert({
          ref: chat.ref,
          directory: chat.directory,
          home: deps.home,
          untitled: deps.t("untitled chat"),
          empty: deps.t("the chat file is empty"),
        })
        const id = await deps.importSession(data)
        await Ledger.write(deps.data, (ledger) => {
          ledger.chats[key] = id
        })
        known[key] = id
        save({ done: job.done + 1, moved: job.moved + 1 })
      } catch (err) {
        const reason =
          err instanceof ChatUnreadable
            ? err.reason
            : err instanceof Error && err.message
              ? err.message
              : deps.t("the chat could not be read")
        save({ done: job.done + 1, skipped: [...job.skipped, { name, reason }] })
      }
    }
    save({ state: "done", finished: deps.now() }, true)
  } catch (err) {
    save({ state: "failed", finished: deps.now(), error: err instanceof Error ? err.message : String(err) }, true)
  }
  return job
}

// Buff (#1138): шов между поиском чатов и их переводом. Поиск (`chat-list.ts`) находит чаты
// Claude Code и Codex дёшево — взглядом разборщика (`chats/*.peek`) на начало и конец файла — и
// отдаёт `ChatRef`. Перевод (`ConvertChat`, по умолчанию — разборщики `chats/`) получает `ChatRef` и
// каталог, где чат будет жить, и отдаёт `SessionTransfer.Data` с меткой источника; движок кладёт его
// через `SessionTransfer.import`. Чат, который не перевести (пуст, не разобрался), — `ChatUnreadable`
// с причиной для человека: такой чат пропускается и называется в итоге.
import type { SessionTransfer } from "@opencode/schema/session-transfer"
import { HarnessChatsClaudeCode, HarnessChatsCodex } from "./chats/index.js"

export type ChatSource = "claude" | "codex"

/** Чат, как его нашёл поиск. */
export interface ChatRef {
  source: ChatSource
  /** Номер чата у источника: `sessionId` Claude Code, `id` из `session_meta` Codex. */
  id: string
  /** Файл чата: `~/.claude/projects/<…>/<id>.jsonl` или `~/.codex/sessions/…/rollout-….jsonl`. */
  file: string
  title: string
  /** Эпоха, мс. */
  created?: number
  updated: number
  /** Рабочий каталог из записей чата (настоящий путь, а не имя каталога в `~/.claude/projects`). */
  cwd?: string
}

export interface ConvertInput {
  ref: ChatRef
  /** Каталог чата на машине: его проект, если папка есть на диске, иначе дом. */
  directory: string
  home: string
  /** Название, когда у чата его нет. */
  untitled: string
  /** Причина «чат пуст» на языке человека. */
  empty: string
}

/** Перевод чата: то, что примет `SessionTransfer.import`. */
export type ConvertChat = (input: ConvertInput) => Promise<SessionTransfer.Data>

/** Чат не перевести: `reason` — для человека, на его языке. */
export class ChatUnreadable extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}

/** Перевод разборщиками `chats/`: чат без единого сообщения — не перевести. */
export const convertChat: ConvertChat = async (input) => {
  const options = {
    directory: input.directory,
    home: input.home,
    untitled: input.untitled,
    ...(input.ref.title ? { title: input.ref.title } : {}),
  }
  const converted =
    input.ref.source === "claude"
      ? await HarnessChatsClaudeCode.convert(input.ref.file, options)
      : await HarnessChatsCodex.convert(input.ref.file, options)
  if (!converted.data.messages.length) throw new ChatUnreadable(input.empty)
  return converted.data
}

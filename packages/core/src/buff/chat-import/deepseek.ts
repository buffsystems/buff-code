export * as ChatImportDeepSeek from "./deepseek.js"

// Buff (#973): выгрузка DeepSeek. Два вида, оба — дерево сообщений: повтор ответа даёт ветвь.
// Старый — `conversations.json`, у чата `mapping` (как у ChatGPT), текст — в `message.fragments`.
// Новый (`manifest.json`, `export_format_version`) — по файлу на чат в `chat_sessions/`, у
// сообщения `parent_id`, видимая ветвь кончается на `current_message_id`; картинки — в
// `chat_sessions/<id>_files/`. Фрагменты: REQUEST — слова человека, RESPONSE — ответ, THINK —
// рассуждение, FILE — файл; поиск и инструменты не переносятся.
import { ChatImportChatGPT } from "./chatgpt.js"
import {
  epoch,
  isRecord,
  joinTurns,
  noMissing,
  text,
  type Archive,
  type ImportedChat,
  type ImportedFile,
  type ImportedMessage,
  type Parsed,
} from "./model.js"

/** Старый вид: у сообщений дерева есть `fragments`. */
export function looksLike(conversations: unknown): boolean {
  if (!Array.isArray(conversations)) return false
  return conversations.some(
    (c) =>
      isRecord(c) &&
      isRecord(c.mapping) &&
      Object.values(c.mapping).some((n) => isRecord(n) && isRecord(n.message) && Array.isArray(n.message.fragments)),
  )
}

/** Новый вид: манифест и файлы чатов. */
export const isSessionExport = (names: readonly string[]) =>
  names.some((n) => /(^|\/)manifest\.json$/.test(n)) && names.some((n) => /(^|\/)chat_sessions\/[^/]+\.json$/.test(n))

export async function parse(archive: Archive, conversations?: unknown[]): Promise<Parsed> {
  const missing = noMissing()
  const names = archive.names()
  const chats: ImportedChat[] = []
  if (conversations) {
    for (const conv of conversations) {
      if (!isRecord(conv) || !isRecord(conv.mapping)) continue
      const path = ChatImportChatGPT.visiblePath(conv.mapping, text(conv.current_node) || text(conv.current_message_id))
      const messages = path.flatMap((n) => (isRecord(n.message) ? turnsOf(n.message, names, missing) : []))
      push(chats, conv, messages)
    }
  } else {
    for (const file of names.filter((n) => /(^|\/)chat_sessions\/[^/]+\.json$/.test(n)).toSorted()) {
      const conv: unknown = JSON.parse(await archive.text(file))
      if (!isRecord(conv) || !Array.isArray(conv.messages)) continue
      const messages = branchOf(
        conv.messages.filter(isRecord),
        text(conv.current_message_id) || String(conv.current_message_id ?? ""),
      )
      push(
        chats,
        conv,
        messages.flatMap((m) => turnsOf(m, names, missing)),
      )
    }
  }
  return { source: "deepseek", chats, projects: [], memory: [], missing }
}

function push(chats: ImportedChat[], conv: Record<string, unknown>, messages: ImportedMessage[]) {
  const joined = joinTurns(messages)
  if (!joined.length) return
  chats.push({
    key: text(conv.id) || String(conv.id ?? ""),
    title: text(conv.title) || undefined,
    created: epoch(conv.inserted_at ?? conv.created_at),
    updated: epoch(conv.updated_at ?? conv.inserted_at),
    messages: joined,
  })
}

/** Ветвь нового вида: от текущего сообщения к корню по `parent_id`; без текущего — весь список. */
function branchOf(messages: Record<string, unknown>[], current: string): Record<string, unknown>[] {
  const byId = new Map(messages.map((m) => [String(m.id ?? m.message_id), m]))
  let at = byId.get(current)
  if (!at) return messages
  const path: Record<string, unknown>[] = []
  const seen = new Set<unknown>()
  while (at && !seen.has(at)) {
    seen.add(at)
    path.push(at)
    at = at.parent_id === null || at.parent_id === undefined ? undefined : byId.get(String(at.parent_id))
  }
  return path.reverse()
}

/** Одно сообщение DeepSeek может нести и вопрос, и ответ: фрагменты по порядку. */
function turnsOf(m: Record<string, unknown>, names: readonly string[], missing: Parsed["missing"]): ImportedMessage[] {
  const time = epoch(m.inserted_at ?? m.created_at)
  const model = text(m.model) || undefined
  const fragments = Array.isArray(m.fragments) ? m.fragments.filter(isRecord) : []
  const roleOf = text(m.role).toUpperCase()
  const out: ImportedMessage[] = []
  let user: ImportedMessage | undefined
  let assistant: ImportedMessage | undefined
  const userTurn = () => (user ??= { role: "user", text: "", time, files: [] })
  const assistantTurn = () => (assistant ??= { role: "assistant", text: "", time, model })
  for (const f of fragments) {
    const kind = text(f.type).toUpperCase()
    const body = text(f.content)
    if (kind === "REQUEST") userTurn().text += body
    else if (kind === "RESPONSE") assistantTurn().text += body
    else if (kind === "THINK") assistantTurn().thinking = (assistant?.thinking ?? "") + body
    else if (kind === "FILE") {
      const file = fileOf(f, names)
      if (file) (roleOf === "ASSISTANT" ? (assistantTurn().files ??= []) : userTurn().files!).push(file)
      else if (f.is_image) missing.pictures++
      else missing.files++
    }
  }
  // Файлы старого вида — при сообщении.
  for (const f of Array.isArray(m.files) ? m.files.filter(isRecord) : []) {
    const file = fileOf(f, names)
    if (file) userTurn().files!.push(file)
    else missing.files++
  }
  if (user) out.push(user)
  if (assistant) out.push(assistant)
  return out
}

function fileOf(f: Record<string, unknown>, names: readonly string[]): ImportedFile | undefined {
  const exported = text(f.export_path)
  const entry = exported ? names.find((n) => n === exported || n.endsWith("/" + exported)) : undefined
  const name = text(f.file_name) || (entry ? entry.split("/").pop() : "") || ""
  if (entry) return { name, entry }
  // Текст файла, который DeepSeek извлёк сам.
  const body = text(f.content) || text(f.text)
  return body && name ? { name, text: body } : undefined
}

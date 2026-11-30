export * as ChatImportChatGPT from "./chatgpt.js"

// Buff (#973): выгрузка ChatGPT (Settings → Data controls → Export). Переписка — дерево `mapping`:
// правки и повторы ответа дают ветви; видимая ветвь — путь от `current_node` к корню. Картинки
// лежат в архиве рядом, их имя начинается с id файла. Проект ChatGPT — только id в чате
// (`conversation_template_id` вида `g-p-…`), без имени. Личные инструкции приходят сообщением
// `user_editable_context` — они идут в память.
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

/** Файлы переписки: `conversations.json` или, в новых выгрузках, `conversations-000.json`, … */
export const conversationFiles = (names: readonly string[]): string[] =>
  names.filter((n) => /(^|\/)conversations(-\d+)?\.json$/.test(n)).toSorted()

/** Похоже ли это на ChatGPT: в чатах есть дерево `mapping` с `author.role`. */
export function looksLike(conversations: unknown): boolean {
  if (!Array.isArray(conversations)) return false
  const first = conversations.find(isRecord)
  return !!first && isRecord(first.mapping) && "current_node" in first
}

export async function parse(archive: Archive, conversations: unknown[]): Promise<Parsed> {
  const names = archive.names()
  const missing = noMissing()
  const memory = new Set<string>()
  const projects = new Map<string, number>()
  const chats: ImportedChat[] = []
  for (const conv of conversations) {
    if (!isRecord(conv) || !isRecord(conv.mapping)) continue
    const project = projectOf(conv)
    if (project && !projects.has(project)) projects.set(project, projects.size + 1)
    const messages: ImportedMessage[] = []
    for (const node of visiblePath(conv.mapping, text(conv.current_node))) {
      const m = node.message
      if (!isRecord(m)) continue
      const ctx = instructionsOf(m)
      if (ctx.length) {
        ctx.forEach((note) => memory.add(note))
        continue
      }
      const turn = messageOf(m, names, missing)
      if (turn) messages.push(turn)
    }
    const joined = joinTurns(messages)
    if (!joined.length) continue
    chats.push({
      key: text(conv.id) || text(conv.conversation_id),
      title: text(conv.title) || undefined,
      created: epoch(conv.create_time),
      updated: epoch(conv.update_time),
      ...(project ? { project } : {}),
      messages: joined,
    })
  }
  return {
    source: "chatgpt",
    chats,
    // Имени у проекта ChatGPT в выгрузке нет: «ChatGPT — проект N» по порядку первого чата.
    projects: [...projects.keys()].map((key) => ({ key, docs: [] })),
    memory: [...memory],
    missing,
  }
}

const projectOf = (conv: Record<string, unknown>): string | undefined => {
  const id = text(conv.conversation_template_id) || text(conv.gizmo_id)
  return id.startsWith("g-p-") ? id : undefined
}

interface Node {
  id?: unknown
  parent?: unknown
  children?: unknown
  message?: unknown
}

/** Видимая ветвь: от `current_node` вверх к корню; без него — по последнему ребёнку от корня. */
export function visiblePath(mapping: Record<string, unknown>, current: string): Node[] {
  const at = (id: unknown) => (typeof id === "string" && isRecord(mapping[id]) ? (mapping[id] as Node) : undefined)
  const path: Node[] = []
  const seen = new Set<unknown>()
  let node = at(current)
  if (!node) {
    // Без указателя — корень и вниз по последним детям.
    let root = Object.values(mapping).find((n) => isRecord(n) && !at((n as Node).parent)) as Node | undefined
    while (root && !seen.has(root)) {
      seen.add(root)
      path.push(root)
      const kids = Array.isArray(root.children) ? root.children : []
      root = at(kids.at(-1))
    }
    return path
  }
  while (node && !seen.has(node)) {
    seen.add(node)
    path.push(node)
    node = at(node.parent)
  }
  return path.reverse()
}

/** Личные инструкции: «о себе» и «как отвечать». */
function instructionsOf(m: Record<string, unknown>): string[] {
  const content = isRecord(m.content) ? m.content : {}
  if (content.content_type !== "user_editable_context") return []
  return [text(content.user_profile), text(content.user_instructions)].map((t) => t.trim()).filter(Boolean)
}

function messageOf(
  m: Record<string, unknown>,
  names: readonly string[],
  missing: Parsed["missing"],
): ImportedMessage | undefined {
  const role = isRecord(m.author) ? m.author.role : undefined
  if (role !== "user" && role !== "assistant") return undefined
  const meta = isRecord(m.metadata) ? m.metadata : {}
  if (meta.is_visually_hidden_from_conversation) return undefined
  const content = isRecord(m.content) ? m.content : {}
  const time = epoch(m.create_time)
  const model = text(meta.model_slug) || undefined
  const kind = content.content_type
  if (kind === "thoughts") {
    const thoughts = Array.isArray(content.thoughts) ? content.thoughts : []
    const thinking = thoughts
      .filter(isRecord)
      .map((t) => [text(t.summary), text(t.content)].filter(Boolean).join("\n"))
      .join("\n\n")
    return role === "assistant" && thinking ? { role, text: "", thinking, time, model } : undefined
  }
  if (kind === "code") {
    const code = text(content.text)
    // Код, который модель запускала у себя: показываем как код в ответе.
    return role === "assistant" && code.trim()
      ? {
          role,
          text: "```" + (text(content.language) === "unknown" ? "" : text(content.language)) + "\n" + code + "\n```",
          time,
          model,
        }
      : undefined
  }
  if (kind !== "text" && kind !== "multimodal_text") return undefined
  const parts = Array.isArray(content.parts) ? content.parts : []
  const words: string[] = []
  const files: ImportedFile[] = []
  for (const part of parts) {
    if (typeof part === "string") words.push(part)
    else if (isRecord(part) && part.content_type === "image_asset_pointer") {
      const file = pictureOf(text(part.asset_pointer), names)
      if (file) files.push(file)
      else missing.pictures++
    }
  }
  for (const a of Array.isArray(meta.attachments) ? meta.attachments : []) {
    if (!isRecord(a)) continue
    const id = text(a.id)
    // Картинки уже пришли частями сообщения; остальные вложения — по id файла в архиве.
    if (files.some((f) => f.entry?.includes(id))) continue
    if (text(a.mime_type).startsWith("image/") && parts.some((p) => isRecord(p) && text(p.asset_pointer).includes(id)))
      continue
    const entry = id ? names.find((n) => baseOf(n).startsWith(id)) : undefined
    if (entry)
      files.push({
        name: text(a.name) || baseOf(entry),
        entry,
        ...(text(a.mime_type) ? { mime: text(a.mime_type) } : {}),
      })
    else missing.files++
  }
  return { role, text: words.join("\n"), time, model, files }
}

const baseOf = (name: string) => name.split("/").pop() ?? name

/** `file-service://file-AbC` или `sediment://file_00…` — файл архива, имя которого начинается с id. */
function pictureOf(pointer: string, names: readonly string[]): ImportedFile | undefined {
  const id = pointer.replace(/^[a-z-]+:\/\//, "")
  if (!id) return undefined
  const entry = names.find((n) => baseOf(n).startsWith(id))
  return entry ? { name: baseOf(entry), entry } : undefined
}

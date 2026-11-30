export * as ChatImportClaude from "./claude.js"

// Buff (#973): выгрузка Claude.ai (Settings → Privacy → Export data). `conversations.json` — список
// чатов с сообщениями по порядку (`chat_messages`), `projects.json` — проекты с инструкциями
// (`prompt_template`) и документами. Самих файлов и картинок в архиве нет: у вложения бывает только
// извлечённый текст (`extracted_content`), остальное — в счёте недостающего. Память — `memories.json`,
// если он есть.
import {
  epoch,
  isRecord,
  joinTurns,
  noMissing,
  text,
  type ImportedChat,
  type ImportedFile,
  type ImportedMessage,
  type ImportedProject,
  type Parsed,
} from "./model.js"

/** Похоже ли это на Claude.ai: у чатов есть `chat_messages`. */
export function looksLike(conversations: unknown): boolean {
  return Array.isArray(conversations) && conversations.some((c) => isRecord(c) && Array.isArray(c.chat_messages))
}

export function parse(conversations: unknown[], projectsFile?: unknown, memoriesFile?: unknown): Parsed {
  const missing = noMissing()
  const chats: ImportedChat[] = []
  for (const conv of conversations) {
    if (!isRecord(conv) || !Array.isArray(conv.chat_messages)) continue
    const messages = joinTurns(
      conv.chat_messages
        .filter(isRecord)
        .map((m) => messageOf(m, missing))
        .filter((m) => !!m),
    )
    if (!messages.length) continue
    const project = text(conv.project_uuid) || (isRecord(conv.project) ? text(conv.project.uuid) : "")
    chats.push({
      key: text(conv.uuid),
      title: text(conv.name) || undefined,
      created: epoch(conv.created_at),
      updated: epoch(conv.updated_at),
      ...(project ? { project } : {}),
      messages,
    })
  }
  return { source: "claude", chats, projects: projectsOf(projectsFile), memory: memoriesOf(memoriesFile), missing }
}

function messageOf(m: Record<string, unknown>, missing: Parsed["missing"]): ImportedMessage | undefined {
  const role = m.sender === "human" ? "user" : m.sender === "assistant" ? "assistant" : undefined
  if (!role) return undefined
  const blocks = Array.isArray(m.content) ? m.content.filter(isRecord) : []
  const words = blocks.filter((b) => b.type === "text").map((b) => text(b.text))
  const thinking = blocks
    .filter((b) => b.type === "thinking")
    .map((b) => text(b.thinking))
    .filter(Boolean)
    .join("\n\n")
  const files: ImportedFile[] = []
  for (const a of Array.isArray(m.attachments) ? m.attachments.filter(isRecord) : []) {
    const name = text(a.file_name) || "attachment.txt"
    const body = text(a.extracted_content)
    if (body) files.push({ name, text: body, ...(text(a.file_type) ? { mime: text(a.file_type) } : {}) })
    else missing.files++
  }
  // `files` — загруженные картинки и документы: в архиве их нет.
  for (const f of Array.isArray(m.files) ? m.files.filter(isRecord) : []) {
    if (/\.(png|jpe?g|gif|webp|heic)$/i.test(text(f.file_name)) || text(f.file_kind) === "image") missing.pictures++
    else missing.files++
  }
  return {
    role,
    // Старые выгрузки — только `text`; новые — блоки `content`.
    text: words.length ? words.join("\n\n") : text(m.text),
    ...(thinking ? { thinking } : {}),
    time: epoch(m.created_at),
    files,
  }
}

function projectsOf(file: unknown): ImportedProject[] {
  if (!Array.isArray(file)) return []
  return file.filter(isRecord).map((p) => ({
    key: text(p.uuid),
    name: text(p.name) || undefined,
    instructions:
      [text(p.description), text(p.prompt_template)]
        .map((t) => t.trim())
        .filter(Boolean)
        .join("\n\n") || undefined,
    docs: (Array.isArray(p.docs) ? p.docs.filter(isRecord) : [])
      .map((d) => ({ name: text(d.filename) || "document.md", text: text(d.content) }))
      .filter((d) => d.text),
  }))
}

/** `memories.json`: строки памяти — у разговоров (`conversations_memory`) и у проектов. */
function memoriesOf(file: unknown): string[] {
  const out: string[] = []
  const add = (v: unknown) => {
    if (typeof v === "string")
      out.push(...v.split(/\n\s*\n|\n(?=[-*•] )/).map((s) => s.replace(/^[-*•]\s*/, "").trim()))
    else if (Array.isArray(v)) v.forEach(add)
    else if (isRecord(v)) add(v.conversations_memory ?? v.memory ?? v.text)
  }
  add(file)
  return [...new Set(out.filter(Boolean))]
}

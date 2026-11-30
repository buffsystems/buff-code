export * as ChatImportGrok from "./grok.js"

// Buff (#973): выгрузка Grok (accounts.x.ai → Download account data). Переписка —
// `prod-grok-backend.json`: у чата список ответов (`responses`), у ответа `parent_response_id` —
// повтор и правка дают ветви; видимая ветвь — к самому позднему ответу. Загруженные файлы — в
// `prod-mc-asset-server/<id>/content`, без расширения: тип угадываем по первым байтам.
import {
  epoch,
  isRecord,
  joinTurns,
  noMissing,
  text,
  type ImportedChat,
  type ImportedFile,
  type ImportedMessage,
  type Parsed,
} from "./model.js"

export const backendFile = (names: readonly string[]) => names.find((n) => /(^|\/)prod-grok-backend\.json$/.test(n))

export function parse(backend: unknown, names: readonly string[]): Parsed {
  const missing = noMissing()
  const chats: ImportedChat[] = []
  const list = isRecord(backend) && Array.isArray(backend.conversations) ? backend.conversations.filter(isRecord) : []
  for (const item of list) {
    const conv = isRecord(item.conversation) ? item.conversation : item
    const responses = (Array.isArray(item.responses) ? item.responses : [])
      .filter(isRecord)
      .map((r) => (isRecord(r.response) ? r.response : r))
    const messages = joinTurns(
      branchOf(responses)
        .map((r) => messageOf(r, names, missing))
        .filter((m) => !!m),
    )
    if (!messages.length) continue
    chats.push({
      key: text(conv.id) || text(conv.conversation_id),
      title: text(conv.title) || undefined,
      created: epoch(conv.create_time),
      updated: epoch(conv.modify_time ?? conv.create_time),
      messages,
    })
  }
  return { source: "grok", chats, projects: [], memory: [], missing }
}

const idOf = (r: Record<string, unknown>) => text(r._id) || text(r.response_id) || text(r.id)

function branchOf(responses: Record<string, unknown>[]): Record<string, unknown>[] {
  if (!responses.some((r) => text(r.parent_response_id))) return responses
  const byId = new Map(responses.map((r) => [idOf(r), r]))
  const latest = responses.reduce((a, b) => ((epoch(b.create_time) ?? 0) >= (epoch(a.create_time) ?? 0) ? b : a))
  const path: Record<string, unknown>[] = []
  const seen = new Set<unknown>()
  let at: Record<string, unknown> | undefined = latest
  while (at && !seen.has(at)) {
    seen.add(at)
    path.push(at)
    at = byId.get(text(at.parent_response_id))
  }
  return path.reverse()
}

function messageOf(
  r: Record<string, unknown>,
  names: readonly string[],
  missing: Parsed["missing"],
): ImportedMessage | undefined {
  const sender = text(r.sender).toLowerCase()
  const role = sender === "human" || sender === "user" ? "user" : sender ? "assistant" : undefined
  if (!role) return undefined
  const files: ImportedFile[] = []
  for (const id of Array.isArray(r.file_attachments) ? r.file_attachments : []) {
    const key = typeof id === "string" ? id : isRecord(id) ? text(id.id) || text(id.fileMetadataId) : ""
    const entry = key
      ? names.find((n) => n.includes(`prod-mc-asset-server/`) && n.includes(`/${key}/`) && n.endsWith("/content"))
      : undefined
    if (entry) files.push({ name: key, entry })
    else missing.files++
  }
  // Картинки, нарисованные Grok, — только ссылки на его сервер.
  missing.pictures += Array.isArray(r.generated_image_urls) ? r.generated_image_urls.length : 0
  const thinking = text(r.thinking_trace).trim()
  return {
    role,
    text: text(r.message),
    ...(role === "assistant" && thinking ? { thinking } : {}),
    time: epoch(r.create_time),
    ...(role === "assistant" && text(r.model) ? { model: text(r.model) } : {}),
    files,
  }
}

/** Тип файла без расширения — по первым байтам; имя получает расширение. */
export function sniff(bytes: Uint8Array): { mime: string; ext: string } {
  const b = bytes
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { mime: "image/png", ext: "png" }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { mime: "image/gif", ext: "gif" }
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45)
    return { mime: "image/webp", ext: "webp" }
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return { mime: "application/pdf", ext: "pdf" }
  return { mime: "application/octet-stream", ext: "bin" }
}

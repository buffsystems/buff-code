// Buff (#973): какой сервис выгрузил архив — по его файлам, и разбор нужным разборщиком.
// ChatGPT, ChatImportClaude.ai и старый DeepSeek кладут одинаковое имя `conversations.json`: различаются
// они по устройству чатов.
import { ChatImportChatGPT } from "./chatgpt.js"
import { ChatImportClaude } from "./claude.js"
import { ChatImportDeepSeek } from "./deepseek.js"
import { ChatImportGrok } from "./grok.js"
import type { Archive, Parsed } from "./model.js"

export class UnknownArchive extends Error {
  constructor() {
    super("This file is not a chat export of ChatGPT, Claude, DeepSeek or Grok")
  }
}

const json = async (archive: Archive, name: string | undefined): Promise<unknown> => {
  if (!name) return undefined
  try {
    return JSON.parse(await archive.text(name))
  } catch {
    return undefined
  }
}

const find = (names: readonly string[], file: string) => names.find((n) => n === file || n.endsWith("/" + file))

export async function parseArchive(archive: Archive): Promise<Parsed> {
  const names = archive.names()
  const grok = ChatImportGrok.backendFile(names)
  if (grok) return ChatImportGrok.parse(await json(archive, grok), names)
  if (ChatImportDeepSeek.isSessionExport(names)) return ChatImportDeepSeek.parse(archive)
  const files = ChatImportChatGPT.conversationFiles(names)
  // Одиночный JSON без привычного имени — тоже список чатов.
  const lists = files.length ? files : names.filter((n) => n.endsWith(".json")).slice(0, 1)
  const conversations: unknown[] = []
  for (const file of lists) {
    const list = await json(archive, file)
    if (Array.isArray(list)) conversations.push(...list)
    // Файл Grok, переименованный или вынутый из архива.
    else if (list && typeof list === "object" && Array.isArray((list as { conversations?: unknown }).conversations)) {
      const parsed = ChatImportGrok.parse(list, names)
      if (parsed.chats.length) return parsed
    }
  }
  if (ChatImportClaude.looksLike(conversations))
    return ChatImportClaude.parse(
      conversations,
      await json(archive, find(names, "projects.json")),
      await json(archive, find(names, "memories.json")),
    )
  if (ChatImportDeepSeek.looksLike(conversations)) return ChatImportDeepSeek.parse(archive, conversations)
  if (ChatImportChatGPT.looksLike(conversations)) return ChatImportChatGPT.parse(archive, conversations)
  throw new UnknownArchive()
}

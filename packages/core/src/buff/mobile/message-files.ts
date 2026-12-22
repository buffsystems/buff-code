// Buff (#1078, #1212): файлы, приложенные человеком, лежат в сообщении base64 — мегабайты. В ленте у
// файла имя, тип и размер; сообщение для ленты (`small`) несёт картинки уменьшенными; сам файл
// клиент читает по частям (`message.file`).
import type { MachineLimits } from "./api-kit.js"
import { smallPicture } from "./api-storage.js"
import { phoneRefusal } from "./refusal.js"

interface FileRec {
  mime?: unknown
  name?: unknown
  data?: unknown
  mention?: unknown
}

/** Байты за текстом base64: три на каждые четыре знака, без добивки. */
const base64Bytes = (data: string): number =>
  Math.max(0, Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0))

const filesOf = (message: unknown): FileRec[] | undefined => {
  const files = (message as { files?: unknown } | null)?.files
  return Array.isArray(files) ? files : undefined
}

const held = (file: FileRec): FileRec => {
  if (typeof file?.data !== "string") return file
  const { data, ...rest } = file
  return { ...rest, size: base64Bytes(data as string), withheld: true } as FileRec
}

/** Сообщение, у файлов которого только имя, тип и размер. */
export const withoutBytes = (message: unknown): unknown => {
  const files = filesOf(message)
  return files ? { ...(message as object), files: files.map(held) } : message
}

/** Ответ движка на принятое сообщение: он повторяет его целиком, а телефон только что сам прислал эти файлы. */
export const admitted = (reply: unknown): unknown => {
  const { data } = (reply ?? {}) as { data?: { payload?: unknown } }
  return data?.payload ? { ...(reply as object), data: { ...data, payload: withoutBytes(data.payload) } } : reply
}

/**
 * Сообщение для ленты: картинки уменьшены, вставленный текст (#1146) цел — его читают на месте, прочие
 * файлы без байтов. Картинка, которую уменьшить нельзя, идёт как есть: иначе её нечем показать.
 */
export async function withSmallPictures(key: string, message: unknown, limits: MachineLimits): Promise<unknown> {
  const files = filesOf(message)
  if (!files) return message
  const small = await Promise.all(
    files.map(async (file, index) => {
      const { mime, data } = file ?? {}
      if (typeof mime !== "string" || typeof data !== "string") return file
      if (mime.startsWith("image/")) {
        const made = await smallPicture([key, index].join("\0"), { name: String(file.name ?? ""), mime, limits }, async () => data)
        return made ? { ...file, mime: made.mime, data: made.base64, size: base64Bytes(data) } : file
      }
      return mime.startsWith("text/") && file.mention ? file : held(file)
    }),
  )
  return { ...(message as object), files: small }
}

/** Файл сообщения по его месту — байтами. */
export function fileAt(message: unknown, index: unknown): { path: string; mime: string; bytes: Buffer } {
  const file = filesOf(message)?.[Number(index)]
  if (typeof file?.data !== "string") throw phoneRefusal("No such file")
  return {
    path: typeof file.name === "string" ? file.name : "",
    mime: typeof file.mime === "string" ? file.mime : "application/octet-stream",
    bytes: Buffer.from(file.data, "base64"),
  }
}

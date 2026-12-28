// Buff (#1212): часть файла для клиента. Файл папки чата и файл сообщения читаются одинаково: клиент
// называет, откуда, и получает байты с указанием, где начинается следующая часть. Попросил посылкой
// (`via: "parcel"`) — часть крупнее и идёт мимо канала, через файловый шлюз; шлюз не взял — та же
// часть канала, что и всегда.
import { open, stat } from "node:fs/promises"
import { PARCEL_BYTES, type Parcels } from "@buff/mobile-protocol"
import { parcelOf } from "./offers.js"
import { phoneRefusal } from "./refusal.js"

/**
 * Часть, идущая по каналу: с base64 и словами ответа — один кадр (128 КБ), не два. Кратна трём: base64
 * частей склеивается без заполнителей, и телефон собирает большой файл целиком (#708).
 */
export const READ_PART = 93 * 1024
/**
 * Телефону, чей канал передаёт байты сжатыми кадрами (`z`, #1296): столько оставшегося файла приходит
 * одним ответом скорее, чем через шлюз, где на посылку уходит несколько оборотов.
 */
const READ_WHOLE = 512 * 1024

export interface Cut {
  path: string
  mime: string
  size: number
  from: number
  bytes: Uint8Array
}

export type IsText = (mime: string, bytes: Uint8Array) => boolean

const start = (from: unknown) => Math.max(0, Number(from ?? 0) || 0)

/** Кусок файла на диске — читается только он. */
export async function cutFile(
  whole: string,
  given: { path: string; mime: string; from: unknown },
  length: number,
): Promise<Cut> {
  const info = await stat(whole).catch(() => undefined)
  if (!info?.isFile()) throw phoneRefusal("No such file")
  const from = start(given.from)
  const handle = await open(whole, "r")
  try {
    const buffer = Buffer.alloc(Math.max(0, Math.min(length, info.size - from)))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from)
    return { path: given.path, mime: given.mime, size: info.size, from, bytes: buffer.subarray(0, bytesRead) }
  } finally {
    await handle.close()
  }
}

/** Кусок того, что уже в памяти. */
export function cutBytes(all: Uint8Array, given: { path: string; mime: string; from: unknown }, length: number): Cut {
  const from = start(given.from)
  return { path: given.path, mime: given.mime, size: all.length, from, bytes: all.subarray(from, from + length) }
}

const head = ({ path, mime, size, from, bytes }: Cut) => ({
  path,
  mime,
  size,
  from,
  ...(from + bytes.length < size ? { next: from + bytes.length } : {}),
})

/** Ответ по каналу: текст текстом (`raw` — всегда байтами), остальное base64. */
export const inline = (cut: Cut, raw: boolean, isText: IsText) => ({
  ...head(cut),
  ...(!raw && isText(cut.mime, cut.bytes)
    ? { text: new TextDecoder().decode(cut.bytes) }
    : { base64: Buffer.from(cut.bytes).toString("base64") }),
})

/** Часть файла, как её попросили: посылкой или по каналу. `cut` — кусок нужной длины. */
export async function filePart(
  cut: (length: number) => Promise<Cut>,
  args: Record<string, unknown>,
  { parcels, isText }: { parcels?: Parcels; isText: IsText },
) {
  const raw = args.raw === true
  if (raw && args.via === "parcel" && parcels?.ready()) {
    const large = await cut(PARCEL_BYTES)
    // Что помещается в один кадр, по каналу дойдёт быстрее.
    if (large.bytes.length <= (args.z === true ? READ_WHOLE : READ_PART)) return inline(large, raw, isText)
    const parcel = await parcelOf(parcels, large.bytes, args)
    if (parcel) return { ...head(large), parcel }
  }
  // Картинка для экрана (`screen`), которой копия не нужна: она сама приходит одним ответом.
  if (args.screen === true && args.z === true) {
    const whole = await cut(READ_WHOLE)
    if (whole.mime.startsWith("image/") && whole.bytes.length === whole.size) return inline(whole, raw, isText)
  }
  return inline(await cut(READ_PART), raw, isText)
}

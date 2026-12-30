// Buff (#1078, #1212): файлы, приложенные человеком, лежат в сообщении base64 — мегабайты. В ленте у
// файла имя, тип и размер; сообщение для ленты (`small`) несёт картинки уменьшенными; сам файл
// клиент читает по частям (`message.file`).
import type { MachineLimits } from "./api-kit.js"
import { smallPicture } from "./api-storage.js"
import { shownType } from "./picture-type.js"
import { phoneRefusal } from "./refusal.js"

interface FileRec {
  mime?: unknown
  name?: unknown
  data?: unknown
  mention?: unknown
}

/** Байты за текстом base64: три на каждые четыре знака, без добивки. */
export const base64Bytes = (data: string): number =>
  Math.max(0, Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0))

const filesOf = (message: unknown): FileRec[] | undefined => {
  const files = (message as { files?: unknown } | null)?.files
  return Array.isArray(files) ? files : undefined
}

/** Картинка, которую не уменьшить (SVG, TIFF, HEIC), идёт в ленту как есть, пока весит не больше превью
 *  дюжины фотографий: чертёж на десять мегабайт вместо превью — это минуты на медленной связи (#1296). */
const WHOLE_MAX = 512 * 1024

const held = (file: FileRec): FileRec => {
  if (typeof file?.data !== "string") return file
  const { data, ...rest } = file
  if (typeof rest.mime === "string") rest.mime = shownType(rest.mime)
  return { ...rest, size: base64Bytes(data as string), withheld: true } as FileRec
}

/** Сообщение, у файлов которого только имя, тип и размер. */
export const withoutBytes = (message: unknown): unknown => {
  const files = filesOf(message)
  return files ? { ...(message as object), files: files.map(held) } : message
}

interface PathFile {
  readonly name: string
  readonly mime: string
  readonly path: string
  readonly size?: number
  readonly mark?: string
}

/** Файлы, которые модель получила путём (#1303): большой с телефона и любой такой из окна. */
const pathFilesOf = (message: unknown): PathFile[] => {
  const listed = (message as { metadata?: { attachments?: unknown } } | null)?.metadata?.attachments
  return Array.isArray(listed)
    ? listed.filter(
        (one): one is PathFile =>
          typeof one?.name === "string" && typeof one.mime === "string" && typeof one.path === "string",
      )
    : []
}

/**
 * Сообщение с файлами по пути (#1303), как его показывать: текст — какой набрал человек, без строк с
 * путями для модели, а сами файлы — среди прочих, после тех, что лежат в сообщении.
 */
export const withPathFiles = (message: unknown): unknown => {
  const listed = pathFilesOf(message)
  if (!listed.length) return message
  const given = message as { text?: unknown; metadata: { displayText?: unknown } }
  const typed = given.metadata.displayText
  const text = typeof typed === "string" ? typed : given.text
  const files = listed.map(({ name, mime, size, mark }) => {
    const start = mark && typeof text === "string" ? text.indexOf(mark) : -1
    return {
      name,
      mime: shownType(mime),
      ...(typeof size === "number" ? { size } : {}),
      withheld: true,
      ...(start < 0 ? {} : { mention: { start, end: start + mark!.length, text: mark } }),
    }
  })
  return { ...given, text, files: [...(filesOf(message) ?? []), ...files] }
}

/** Строка сообщения, которой модель узнаёт о файле на диске, — та же, что пишет окно. */
export const pathLine = ({ path, mark }: Pick<PathFile, "path" | "mark">): string =>
  `${mark ? `${mark} ` : ""}Attached file: \`${path}\``

/** Ответ движка на принятое сообщение: он повторяет его целиком, а телефон только что сам прислал эти файлы. */
export const admitted = (reply: unknown): unknown => {
  const { data } = (reply ?? {}) as { data?: { payload?: unknown } }
  return data?.payload ? { ...(reply as object), data: { ...data, payload: withPathFiles(withoutBytes(data.payload)) } } : reply
}

/**
 * Сообщение для ленты: картинки уменьшены, вставленный текст (#1146) цел — его читают на месте, прочие
 * файлы без байтов. Небольшая картинка, которую уменьшить нельзя, идёт как есть: иначе её нечем
 * показать; большая — карточкой, её открывают (`message.file`).
 */
export async function withSmallPictures(key: string, message: unknown, limits: MachineLimits): Promise<unknown> {
  const files = filesOf(message)
  if (!files) return message
  const small = await Promise.all(
    files.map(async (file, index) => {
      const { data } = file ?? {}
      if (typeof file?.mime !== "string" || typeof data !== "string") return file
      const mime = shownType(file.mime)
      if (mime.startsWith("image/")) {
        const made = await smallPicture([key, index].join("\0"), { name: String(file.name ?? ""), mime, limits }, async () => data)
        return made ? { ...file, mime: made.mime, data: made.base64, size: base64Bytes(data) } : base64Bytes(data) > WHOLE_MAX ? held(file) : file
      }
      return mime.startsWith("text/") && file.mention ? file : held(file)
    }),
  )
  return { ...(message as object), files: small }
}

export type MessageFile = { path: string; mime: string } & ({ bytes: Buffer } | { whole: string })

/** Файл сообщения по его месту — байтами, а отданный путём — местом на диске. */
export function fileAt(message: unknown, index: unknown): MessageFile {
  const inside = filesOf(message) ?? []
  const byPath = pathFilesOf(message)[Number(index) - inside.length]
  if (byPath) return { path: byPath.name, mime: shownType(byPath.mime), whole: byPath.path }
  const file = inside[Number(index)]
  if (typeof file?.data !== "string") throw phoneRefusal("No such file")
  return {
    path: typeof file.name === "string" ? file.name : "",
    mime: typeof file.mime === "string" ? shownType(file.mime) : "application/octet-stream",
    bytes: Buffer.from(file.data, "base64"),
  }
}

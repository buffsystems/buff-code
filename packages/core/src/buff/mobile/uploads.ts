// Файлы, которые телефон прислал частями и ещё не сослался на них сообщением.
// Неотправленный держится полчаса после последней своей части, а не до перезапуска службы: на медленной
// связи файл идёт дольше самого срока (#1296). Файл, который больше вложения сообщения, копится на
// диске (#1303): предела у файла на своём компьютере нет, а у памяти есть.
import { randomUUID } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdir, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { pipeline } from "node:stream/promises"

/** Столько движок принимает содержимым сообщения; больше — модель получает путь к файлу, как у окна. */
export const INLINE_MAX = 20 * 1024 * 1024

/** Часть файла: base64 в памяти или файл на диске. */
export type Part = string | { readonly at: string }

export interface Upload {
  name: string
  mime: string
  parts: Part[]
  of: number
  /** Где лежат его части, если они на диске. */
  folder?: string
}

const KEPT_MS = 30 * 60_000

export class Uploads {
  // Одни и те же байты, порезанные по-разному, — разные наборы частей.
  private readonly all = new Map<string, { sets: Map<number, Upload>; timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly keptMs = KEPT_MS) {}

  /** Место под файл; каждая его часть продлевает срок. */
  of(id: string, first: Upload): Upload {
    const had = this.all.get(id)
    if (had) clearTimeout(had.timer)
    const sets = had?.sets ?? new Map<number, Upload>()
    const timer = setTimeout(() => this.drop(id), this.keptMs)
    timer.unref()
    this.all.set(id, { sets, timer })
    const known = sets.get(first.of) ?? first
    sets.set(first.of, known)
    return known
  }

  /** Целиком загруженный файл, один раз; `undefined` — такого нет или догрузился не весь. */
  take(id: string): Upload | undefined {
    const whole = [...(this.all.get(id)?.sets.values() ?? [])].find(
      (one) => one.parts.filter((x) => x !== undefined).length === one.of,
    )
    if (whole) this.drop(id, whole)
    return whole
  }

  /** Файл больше не нужен; `but` — набор, чьи части ещё читают. */
  drop(id: string, but?: Upload): void {
    const had = this.all.get(id)
    clearTimeout(had?.timer)
    this.all.delete(id)
    for (const one of had?.sets.values() ?? []) if (one !== but) clear(one)
  }
}

const clear = (one: Upload) => {
  if (one.folder) void rm(one.folder, { recursive: true, force: true }).catch(() => undefined)
}

/** Кладёт часть большого файла на диск, в папку этого файла под `root`. */
export async function putPart(root: string, one: Upload, seq: number, bytes: Uint8Array): Promise<void> {
  one.folder ??= path.join(root, `.${randomUUID()}`)
  const at = path.join(one.folder, String(seq))
  await mkdir(one.folder, { recursive: true })
  await writeFile(at, bytes)
  one.parts[seq] = { at }
}

/** Сколько байт в загруженном файле. */
export async function sizeOf(one: Upload): Promise<number> {
  const sizes = await Promise.all(
    one.parts.map(async (part) => (typeof part === "string" ? Buffer.byteLength(part, "base64") : (await stat(part.at)).size)),
  )
  return sizes.reduce((sum, size) => sum + size, 0)
}

/** Содержимое файла, части которого в памяти. */
export const base64Of = (one: Upload): string => one.parts.map((part) => (typeof part === "string" ? part : "")).join("")

/** Собирает файл в `target` — часть за частью, не держа его в памяти; части после этого не нужны. */
export async function assemble(one: Upload, target: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true })
  const pieces = async function* () {
    for (const part of one.parts)
      if (typeof part === "string") yield Buffer.from(part, "base64")
      else yield* createReadStream(part.at)
  }
  await pipeline(pieces, createWriteStream(target))
  clear(one)
}

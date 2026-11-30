// Buff (#973): архив выгрузки, пришедший частями, — с телефона, из веба или окна, когда файл не
// лежит на этой машине. Архив бывает в сотни МБ: части пишутся прямо в файл на диске, по порядку,
// а не копятся в памяти; предел — свой (`importMaxBytes`). Брошенная загрузка удаляется.
import { appendFile, mkdir, rm, stat } from "node:fs/promises"
import path from "node:path"

export class UploadError extends Error {
  constructor(
    readonly source: string,
    readonly params?: Record<string, string | number>,
  ) {
    super(source)
  }
}

interface Upload {
  file: string
  next: number
  of: number
  bytes: number
  at: number
}

/** Загрузка без новых частей дольше этого — брошена. */
const STALE_MS = 30 * 60_000

export interface Part {
  id: string
  seq: number
  of: number
  name?: string
  /** base64 */
  data: string
}

export function uploads(dir: string, max: () => number, now: () => number = Date.now) {
  const open = new Map<string, Upload>()
  const sweep = async () => {
    for (const [id, u] of open)
      if (now() - u.at > STALE_MS) {
        open.delete(id)
        await rm(u.file, { force: true })
      }
  }
  const broken = () => new UploadError("The file did not upload completely — choose it again")
  return {
    async put(part: Part): Promise<void> {
      await sweep()
      const { id, seq, of } = part
      if (!/^[\w-]{1,64}$/.test(id) || !Number.isInteger(seq) || !Number.isInteger(of) || seq < 0 || seq >= of)
        throw new UploadError("A wrong part of the file")
      let u = open.get(id)
      if (seq === 0) {
        if (u) await rm(u.file, { force: true })
        await mkdir(dir, { recursive: true })
        const ext = path
          .extname(part.name ?? "")
          .slice(0, 8)
          .replace(/[^\w.]/g, "")
        u = { file: path.join(dir, `${id}${ext}`), next: 0, of, bytes: 0, at: now() }
        await rm(u.file, { force: true })
        open.set(id, u)
      }
      if (!u || u.next !== seq || u.of !== of) throw broken()
      const bytes = Buffer.from(part.data, "base64")
      if (u.bytes + bytes.length > max()) {
        open.delete(id)
        await rm(u.file, { force: true })
        throw new UploadError("The file is larger than {n} MB", { n: Math.floor(max() / 1024 / 1024) })
      }
      await appendFile(u.file, bytes)
      u.bytes += bytes.length
      u.next++
      u.at = now()
    },
    /** Файл целиком загруженной части; дальше он — забота того, кто его взял. */
    async take(id: string): Promise<string> {
      const u = open.get(id)
      if (!u || u.next !== u.of || !(await stat(u.file).catch(() => undefined))) throw broken()
      open.delete(id)
      return u.file
    },
  }
}

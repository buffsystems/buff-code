// Buff (#973): архив выгрузки с диска машины. Выгрузки приходят zip-архивом (бывают и в сотни МБ —
// с картинками), поэтому читается только оглавление, а файл — когда он нужен. DeepSeek и другие
// отдают и одиночный JSON: это архив из одного файла.
import { open, type FileHandle } from "node:fs/promises"
import path from "node:path"
import { inflateRawSync } from "node:zlib"
import type { Archive } from "./model.js"

interface Entry {
  method: number
  compressed: number
  size: number
  offset: number
}

export class ArchiveError extends Error {}

/** Открыть файл выгрузки; закрыть — `close()`. */
export async function openArchive(file: string): Promise<Archive & { close(): Promise<void> }> {
  const fd = await open(file, "r")
  try {
    const head = await read(fd, 0, 4)
    if (head[0] === 0x50 && head[1] === 0x4b) {
      const entries = await centralDirectory(fd)
      return zipArchive(fd, entries)
    }
    const name = path.basename(file)
    const whole = async () => new Uint8Array(await fd.readFile())
    return {
      names: () => [name],
      bytes: async (n) => (n === name ? whole() : missing(n)),
      text: async (n) => (n === name ? new TextDecoder().decode(await whole()) : missing(n)),
      close: () => fd.close(),
    }
  } catch (err) {
    await fd.close()
    throw err
  }
}

const missing = (name: string): never => {
  throw new ArchiveError(`No ${name} in the archive`)
}

async function read(fd: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await fd.read(buffer, 0, length, position)
  return buffer.subarray(0, bytesRead)
}

async function centralDirectory(fd: FileHandle): Promise<Map<string, Entry>> {
  const size = (await fd.stat()).size
  const tail = Math.min(size, 65_557)
  const end = await read(fd, size - tail, tail)
  let at = -1
  for (let i = end.length - 22; i >= 0; i--)
    if (end.readUInt32LE(i) === 0x06054b50) {
      at = i
      break
    }
  if (at < 0) throw new ArchiveError("Not a zip archive")
  let count = end.readUInt16LE(at + 10)
  let dirSize = end.readUInt32LE(at + 12)
  let dirOffset = end.readUInt32LE(at + 16)
  // Zip64: большие архивы хранят размеры в своей записи перед обычной.
  if (dirOffset === 0xffffffff || count === 0xffff) {
    const locator = at - 20
    if (locator >= 0 && end.readUInt32LE(locator) === 0x07064b50) {
      const record = await read(fd, Number(end.readBigUInt64LE(locator + 8)), 56)
      count = Number(record.readBigUInt64LE(32))
      dirSize = Number(record.readBigUInt64LE(40))
      dirOffset = Number(record.readBigUInt64LE(48))
    }
  }
  const dir = await read(fd, dirOffset, dirSize)
  const entries = new Map<string, Entry>()
  let p = 0
  for (let n = 0; n < count && p + 46 <= dir.length; n++) {
    if (dir.readUInt32LE(p) !== 0x02014b50) break
    const flags = dir.readUInt16LE(p + 8)
    const method = dir.readUInt16LE(p + 10)
    let compressed = dir.readUInt32LE(p + 20)
    let length = dir.readUInt32LE(p + 24)
    const nameLength = dir.readUInt16LE(p + 28)
    const extraLength = dir.readUInt16LE(p + 30)
    const commentLength = dir.readUInt16LE(p + 32)
    let offset = dir.readUInt32LE(p + 42)
    const rawName = dir.subarray(p + 46, p + 46 + nameLength)
    // Флаг 11 — имя в UTF-8; без него архиваторы всё равно чаще пишут UTF-8.
    const name = new TextDecoder(flags & 0x800 ? "utf-8" : "utf-8").decode(rawName)
    const extra = dir.subarray(p + 46 + nameLength, p + 46 + nameLength + extraLength)
    for (let e = 0; e + 4 <= extra.length; ) {
      const id = extra.readUInt16LE(e)
      const len = extra.readUInt16LE(e + 2)
      if (id === 0x0001) {
        let q = e + 4
        if (length === 0xffffffff) ((length = Number(extra.readBigUInt64LE(q))), (q += 8))
        if (compressed === 0xffffffff) ((compressed = Number(extra.readBigUInt64LE(q))), (q += 8))
        if (offset === 0xffffffff) offset = Number(extra.readBigUInt64LE(q))
      }
      e += 4 + len
    }
    if (!name.endsWith("/")) entries.set(name, { method, compressed, size: length, offset })
    p += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function zipArchive(fd: FileHandle, entries: Map<string, Entry>): Archive & { close(): Promise<void> } {
  const names = [...entries.keys()]
  const bytes = async (name: string): Promise<Uint8Array> => {
    const entry = entries.get(name) ?? missing(name)
    const local = await read(fd, entry.offset, 30)
    if (local.readUInt32LE(0) !== 0x04034b50) throw new ArchiveError(`Broken entry ${name}`)
    const start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
    const data = await read(fd, start, entry.compressed)
    if (entry.method === 0) return new Uint8Array(data)
    if (entry.method === 8) return new Uint8Array(inflateRawSync(data))
    throw new ArchiveError(`Unsupported compression in ${name}`)
  }
  return {
    names: () => names,
    bytes,
    text: async (name) => new TextDecoder().decode(await bytes(name)),
    close: () => fd.close(),
  }
}

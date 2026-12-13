export * as WindowsToolsTar from "./tar.js"

import { mkdir, open } from "node:fs/promises"
import path from "path"

/**
 * Распаковка tar потоком (#1135). Архивы набора — tar.zst: zstd втрое меньше gzip на дереве Git
 * for Windows, а `Bun.Archive` читает только tar и tar.gz, и то целиком в памяти (полгигабайта).
 * Поток: zstd распаковывает node:zlib, tar разбирается здесь — по 512-байтным блокам, файлы
 * пишутся по кускам. Понимает ustar с префиксом, длинные имена pax и GNU. Ссылки пропускает:
 * в Windows для них нужны права, а в архивах набора это лишь `/dev/fd` и подобное — их msys
 * изображает сам. Путь наружу каталога (`..`, абсолютный, с диском) — отказ всего архива.
 */

const BLOCK = 512
const PIECE = 1 << 20

export class TarError extends Error {}

export async function extract(source: AsyncIterable<Uint8Array>, target: string) {
  const reader = blocks(source)
  const state: { name?: string; size?: number } = {}
  const counts = { files: 0, skipped: 0 }
  for (;;) {
    const header = await reader.read(BLOCK)
    if (!header || header.every((byte) => byte === 0)) return counts
    const entry = parse(header)
    const size = state.size ?? entry.size
    const name = state.name ?? entry.name
    state.name = undefined
    state.size = undefined
    const padded = Math.ceil(size / BLOCK) * BLOCK
    if (entry.type === "x" || entry.type === "L") {
      const data = await reader.need(padded)
      const text = new TextDecoder().decode(data.subarray(0, size))
      if (entry.type === "L") state.name = text.replace(/\0+$/, "")
      else Object.assign(state, pax(text))
      continue
    }
    if (entry.type === "0" || entry.type === "\0" || entry.type === "7") {
      const file = inside(target, name)
      if (file === path.join(target)) throw new TarError(`tar: file entry without a name`)
      await write(reader, file, size)
      await reader.skip(padded - size)
      counts.files++
      continue
    }
    if (entry.type === "5") {
      await mkdir(inside(target, name), { recursive: true })
      continue
    }
    // Ссылки, устройства, глобальные заголовки pax — в Windows не нужны.
    await reader.skip(padded)
    if (entry.type !== "g") counts.skipped++
  }
}

/** Путь записи внутри каталога («./» — сам каталог); попытка выйти за него — отказ. */
export function inside(target: string, name: string) {
  const parts = name
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part !== "" && part !== ".")
  if (name.startsWith("/") || /^[a-z]:/i.test(name) || parts.some((part) => part === ".."))
    throw new TarError(`tar: unsafe entry name ${JSON.stringify(name)}`)
  return path.join(target, ...parts)
}

function parse(header: Uint8Array) {
  const text = (start: number, length: number) => {
    const field = header.subarray(start, start + length)
    const end = field.indexOf(0)
    return new TextDecoder().decode(end === -1 ? field : field.subarray(0, end))
  }
  const magic = text(257, 6)
  // Префикс имени — только у POSIX ustar («ustar\0»); у GNU («ustar  ») там время доступа.
  const prefix = magic === "ustar" ? text(345, 155) : ""
  const name = text(0, 100)
  return {
    name: prefix ? `${prefix}/${name}` : name,
    size: number(header.subarray(124, 136)),
    type: String.fromCharCode(header[156] ?? 0),
  }
}

/** Размер: восьмеричный текст или base-256 (старший бит) у больших файлов. */
function number(field: Uint8Array) {
  if ((field[0]! & 0x80) !== 0) return field.subarray(1).reduce((value, byte) => value * 256 + byte, field[0]! & 0x7f)
  const text = new TextDecoder().decode(field).replace(/\0.*$/s, "").trim()
  if (!/^[0-7]*$/.test(text)) throw new TarError(`tar: bad size field ${JSON.stringify(text)}`)
  return text ? parseInt(text, 8) : 0
}

/** Записи pax: «<длина> <ключ>=<значение>\n»; нужны путь и размер. */
function pax(text: string) {
  const result: { name?: string; size?: number } = {}
  for (const line of text.split("\n")) {
    const match = line.match(/^\d+ ([^=]+)=(.*)$/s)
    if (match?.[1] === "path") result.name = match[2]
    if (match?.[1] === "size") result.size = Number(match[2])
  }
  return result
}

async function write(reader: ReturnType<typeof blocks>, file: string, size: number) {
  await mkdir(path.dirname(file), { recursive: true })
  const handle = await open(file, "w")
  try {
    for (let left = size; left > 0; ) {
      const piece = await reader.need(Math.min(left, PIECE))
      await handle.write(piece)
      left -= piece.length
    }
  } finally {
    await handle.close()
  }
}

/** Ровно столько байт, сколько попросили, из потока кусков любой длины. */
function blocks(source: AsyncIterable<Uint8Array>) {
  const iterator = source[Symbol.asyncIterator]()
  const chunks: Uint8Array[] = []
  let buffered = 0
  const fill = async (count: number) => {
    while (buffered < count) {
      const next = await iterator.next()
      if (next.done) return false
      chunks.push(next.value)
      buffered += next.value.length
    }
    return true
  }
  const take = (count: number) => {
    const out = new Uint8Array(count)
    for (let offset = 0; offset < count; ) {
      const head = chunks[0]!
      const used = Math.min(head.length, count - offset)
      out.set(head.subarray(0, used), offset)
      offset += used
      if (used === head.length) chunks.shift()
      else chunks[0] = head.subarray(used)
    }
    buffered -= count
    return out
  }
  const read = async (count: number) => ((await fill(count)) ? take(count) : undefined)
  return {
    read,
    need: async (count: number) => {
      const data = await read(count)
      if (!data) throw new TarError("tar: archive ends early")
      return data
    },
    skip: async (count: number) => {
      for (let left = count; left > 0; ) {
        const step = Math.min(left, PIECE)
        if (!(await read(step))) throw new TarError("tar: archive ends early")
        left -= step
      }
    },
  }
}

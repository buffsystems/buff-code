// Buff (#1138): журнал чата Claude Code и Codex — JSONL, бывает в сотни мегабайт. Читаем его по
// строке, не держа файл в памяти; строку режем по байту `\n` (в UTF-8 он не бывает частью другого
// символа), так что многобайтные символы на границе кусков не ломаются. Последняя строка без `\n`
// помечена: если она не разбирается — файл оборван на записи, это не ошибка разбора.
import { createReadStream } from "node:fs"
import { open } from "node:fs/promises"

export interface Line {
  text: string
  /** Строка кончилась `\n`; нет — последняя строка файла, её могли не дописать. */
  terminated: boolean
}

export async function* lines(file: string): AsyncGenerator<Line> {
  let parts: Buffer[] = []
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
    let from = 0
    for (let at = chunk.indexOf(10, from); at !== -1; at = chunk.indexOf(10, from)) {
      parts.push(chunk.subarray(from, at))
      const text = (parts.length === 1 ? parts[0]! : Buffer.concat(parts)).toString("utf8")
      parts = []
      from = at + 1
      if (text.trim()) yield { text, terminated: true }
    }
    if (from < chunk.length) parts.push(Buffer.from(chunk.subarray(from)))
  }
  const rest = Buffer.concat(parts).toString("utf8")
  if (rest.trim()) yield { text: rest, terminated: false }
}

/**
 * Целые строки из начала и конца файла — для быстрого взгляда на чат (`peek`): строка, разрезанная
 * границей куска, отброшена.
 */
export async function edges(
  file: string,
  head: number,
  tail: number,
): Promise<{ head: string[]; tail: string[]; size: number }> {
  const handle = await open(file, "r")
  try {
    const size = (await handle.stat()).size
    const read = async (position: number, length: number) => {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, position)
      return buffer.subarray(0, bytesRead)
    }
    const first = await read(0, Math.min(head, size))
    const whole = first.length === size
    const headLines = split(first, false, !whole)
    if (whole) return { head: headLines, tail: headLines, size }
    const start = Math.max(0, size - tail)
    const last = await read(start, size - start)
    return { head: headLines, tail: split(last, start > 0, false), size }
  } finally {
    await handle.close()
  }
}

function split(buffer: Buffer, dropFirst: boolean, dropLast: boolean): string[] {
  const out = buffer.toString("utf8").split("\n")
  if (dropFirst) out.shift()
  if (dropLast) out.pop()
  return out.filter((line) => line.trim())
}

/** Строка JSONL — объект или undefined (оборванная, не JSON, не объект). */
export function parse(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

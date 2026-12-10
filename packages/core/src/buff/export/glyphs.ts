export * as BuffExportGlyphs from "./glyphs.js"

/**
 * Какие знаки есть в шрифте (#1122): PDF-движок не ищет замену сам — знак, которого нет в шрифте,
 * выходит пустым квадратом. Здесь — таблица `cmap` файла TTF (форматы 4 и 12) и разбивка текста на
 * куски по первому шрифту цепочки, в котором знак есть. Pure.
 */

export type Coverage = (codePoint: number) => boolean

interface Range {
  readonly from: number
  readonly to: number
}

function format4(view: DataView, at: number): Range[] {
  const segments = view.getUint16(at + 6) / 2
  const ends = at + 14
  const starts = ends + segments * 2 + 2
  return Array.from({ length: segments }, (_, i) => ({
    from: view.getUint16(starts + i * 2),
    to: view.getUint16(ends + i * 2),
  })).filter((range) => range.from !== 0xffff)
}

function format12(view: DataView, at: number): Range[] {
  const groups = view.getUint32(at + 12)
  return Array.from({ length: groups }, (_, i) => ({
    from: view.getUint32(at + 16 + i * 12),
    to: view.getUint32(at + 20 + i * 12),
  }))
}

/** Знаки шрифта по его таблице `cmap`: Unicode-подтаблица (полная — формат 12, иначе 4). */
export function coverage(font: Uint8Array): Coverage {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength)
  const tables = view.getUint16(4)
  const cmap = Array.from({ length: tables }, (_, i) => 12 + i * 16).find(
    (entry) => view.getUint32(entry) === 0x636d6170, // "cmap"
  )
  if (cmap === undefined) return () => false
  const base = view.getUint32(cmap + 8)
  const subtables = Array.from({ length: view.getUint16(base + 2) }, (_, i) => {
    const platform = view.getUint16(base + 4 + i * 8)
    const at = base + view.getUint32(base + 8 + i * 8)
    return { unicode: platform === 0 || platform === 3, at, format: view.getUint16(at) }
  }).filter((sub) => sub.unicode)
  const full = subtables.find((sub) => sub.format === 12)
  const basic = subtables.find((sub) => sub.format === 4)
  const ranges = full ? format12(view, full.at) : basic ? format4(view, basic.at) : []
  return (codePoint) => {
    // Подтаблица упорядочена по знакам — поиск делением пополам: длинный чат — сотни тысяч знаков.
    let low = 0
    let high = ranges.length - 1
    while (low <= high) {
      const middle = (low + high) >> 1
      const range = ranges[middle]!
      if (codePoint < range.from) high = middle - 1
      else if (codePoint > range.to) low = middle + 1
      else return true
    }
    return false
  }
}

/** Невидимые соединители эмодзи и выбор начертания: своего знака у них нет, в PDF они не нужны. */
const INVISIBLE = new Set([0x200d, 0xfe0e, 0xfe0f])

export interface Run {
  readonly text: string
  /** Номер шрифта в цепочке. */
  readonly font: number
}

/**
 * Текст кусками: каждый знак — первым шрифтом цепочки, в котором он есть; знака нет нигде — первым
 * (пробелы и переносы тоже идут первым). Соседние знаки одного шрифта — один кусок.
 */
export function runs(text: string, chain: readonly Coverage[]): Run[] {
  const out: { text: string; font: number }[] = []
  for (const char of text) {
    const code = char.codePointAt(0)!
    if (INVISIBLE.has(code)) continue
    const found = code <= 0x20 ? 0 : chain.findIndex((has) => has(code))
    const font = found < 0 ? 0 : found
    const last = out.at(-1)
    if (last && last.font === font) last.text += char
    else out.push({ text: char, font })
  }
  return out
}

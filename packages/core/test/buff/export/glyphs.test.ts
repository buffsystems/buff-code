// Знаки шрифтов в PDF-выгрузке чата (#1122): каждый знак — из шрифта, где он есть, а не пустым квадратом.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { BuffExportGlyphs } from "../../../src/buff/export/glyphs.js"

const fonts = path.join(import.meta.dir, "../../../src/buff/export/fonts")
const font = (name: string) => BuffExportGlyphs.coverage(new Uint8Array(readFileSync(path.join(fonts, name))))
const geist = font("Geist-Regular.ttf")
const symbols = font("NotoSansSymbols2-Regular.ttf")
const emoji = font("NotoEmoji.ttf")
const code = (char: string) => char.codePointAt(0)!

describe("coverage", () => {
  test("reads the font's own table: Cyrillic and arrows in Geist, check marks and stars only in the symbols", () => {
    for (const char of "Aяё₽→—«") expect(geist(code(char))).toBe(true)
    for (const char of "✓✗★⚠") {
      expect(geist(code(char))).toBe(false)
      expect(symbols(code(char))).toBe(true)
    }
  })

  test("a full table past the basic plane: emoji are found in the emoji font", () => {
    for (const char of "🙂🚀✅") expect(emoji(code(char))).toBe(true)
    expect(geist(code("🙂"))).toBe(false)
  })

  test("a file without a character map covers nothing", () => {
    expect(BuffExportGlyphs.coverage(new Uint8Array(12))(code("A"))).toBe(false)
  })
})

describe("runs", () => {
  const chain = [geist, symbols, emoji]

  test("each sign takes the first font that has it; neighbours of one font stay one run", () => {
    expect(BuffExportGlyphs.runs("Готово ✓ 🚀!", chain)).toEqual([
      { text: "Готово ", font: 0 },
      { text: "✓", font: 1 },
      { text: " ", font: 0 },
      { text: "🚀", font: 2 },
      { text: "!", font: 0 },
    ])
  })

  test("joiners and presentation selectors are dropped; a sign no font has stays with the first", () => {
    expect(BuffExportGlyphs.runs("⚠️ ok", chain)).toEqual([
      { text: "⚠", font: 1 },
      { text: " ok", font: 0 },
    ])
    expect(BuffExportGlyphs.runs("\u{10FFFD}", chain)).toEqual([{ text: "\u{10FFFD}", font: 0 }])
  })
})

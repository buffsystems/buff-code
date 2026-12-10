/// <reference path="./assets.d.ts" />
export * as BuffExportPdf from "./pdf.js"

import pdfMake from "pdfmake/build/pdfmake.js"
import geistRegular from "./fonts/Geist-Regular.ttf" with { type: "file" }
import geistBold from "./fonts/Geist-Bold.ttf" with { type: "file" }
import geistItalic from "./fonts/Geist-Italic.ttf" with { type: "file" }
import geistBoldItalic from "./fonts/Geist-BoldItalic.ttf" with { type: "file" }
import geistMono from "./fonts/GeistMono-Regular.ttf" with { type: "file" }
import notoSymbols from "./fonts/NotoSansSymbols2-Regular.ttf" with { type: "file" }
import notoEmoji from "./fonts/NotoEmoji.ttf" with { type: "file" }
import { BuffExportGlyphs } from "./glyphs.js"
import { BuffExportMarkdown } from "./markdown-nodes.js"

/**
 * Движок PDF-выгрузки (#1122): pdfmake со шрифтами дизайн-системы (Geist) и запасными Noto для
 * знаков и эмодзи, которых в Geist нет. Шрифты зашиты в бинарник; адреса картинок движок не
 * открывает — картинки приходят только байтами.
 */

const FONTS = [
  {
    name: "Geist",
    files: { normal: geistRegular, bold: geistBold, italics: geistItalic, bolditalics: geistBoldItalic },
  },
  { name: "Symbols", files: { normal: notoSymbols } },
  { name: "Emoji", files: { normal: notoEmoji } },
] as const
const MONO = { name: "Mono", file: geistMono }
const VARIANTS = ["normal", "bold", "italics", "bolditalics"] as const
type Variant = (typeof VARIANTS)[number]

const read = async (file: string) => new Uint8Array(await Bun.file(file).arrayBuffer())

async function load(): Promise<BuffExportMarkdown.Fonts> {
  const files: Record<string, string> = {}
  const fonts: Record<string, Record<Variant, string>> = {}
  const coverages: BuffExportGlyphs.Coverage[] = []
  for (const font of FONTS) {
    const given: Partial<Record<Variant, string>> = font.files
    for (const variant of VARIANTS) {
      const bytes = await read(given[variant] ?? font.files.normal)
      files[`${font.name}-${variant}.ttf`] = Buffer.from(bytes).toString("base64")
      if (variant === "normal") coverages.push(BuffExportGlyphs.coverage(bytes))
    }
    fonts[font.name] = Object.fromEntries(
      VARIANTS.map((variant) => [variant, `${font.name}-${variant}.ttf`]),
    ) as Record<Variant, string>
  }
  const mono = await read(MONO.file)
  files["Mono.ttf"] = Buffer.from(mono).toString("base64")
  fonts[MONO.name] = { normal: "Mono.ttf", bold: "Mono.ttf", italics: "Mono.ttf", bolditalics: "Mono.ttf" }
  pdfMake.addVirtualFileSystem(files)
  pdfMake.addFonts(fonts)
  pdfMake.setUrlAccessPolicy(() => false)
  return BuffExportMarkdown.fontsOf({
    names: FONTS.map((font) => font.name),
    coverages,
    mono: { name: MONO.name, coverage: BuffExportGlyphs.coverage(mono) },
  })
}

let ready: Promise<BuffExportMarkdown.Fonts> | undefined

/** PDF-файл документа, собранного `build` со шрифтами движка. */
export async function render(build: (fonts: BuffExportMarkdown.Fonts, font: string) => unknown): Promise<Uint8Array> {
  const fonts = await (ready ??= load())
  return pdfMake.createPdf(build(fonts, FONTS[0].name)).getBuffer()
}

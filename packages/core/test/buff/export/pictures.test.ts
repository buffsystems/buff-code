// Картинки в PDF-выгрузке чата (#1122): размер из самого файла, в пределах страницы.
import { describe, expect, test } from "bun:test"
import { BuffExportPictures } from "../../../src/buff/export/pictures.js"

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR42mP8z8DwnwEJMOIUAADbAwLzRBjkVQAAAABJRU5ErkJggg==",
  "base64",
)
// Минимальный JPEG: SOI, APP0 (длина 16), SOF0 высотой 7 и шириной 5.
const jpeg = new Uint8Array([
  0xff,
  0xd8,
  0xff,
  0xe0,
  0x00,
  0x10,
  ...new Array(14).fill(0),
  0xff,
  0xc0,
  0x00,
  0x11,
  0x08,
  0x00,
  0x07,
  0x00,
  0x05,
  0x03,
  ...new Array(9).fill(0),
])

describe("sizeOf", () => {
  test("PNG from its header, JPEG from its first frame; anything else has no size", () => {
    expect(BuffExportPictures.sizeOf(new Uint8Array(png))).toEqual({ width: 2, height: 3 })
    expect(BuffExportPictures.sizeOf(jpeg)).toEqual({ width: 5, height: 7 })
    expect(BuffExportPictures.sizeOf(new TextEncoder().encode("RIFF....WEBP"))).toBeUndefined()
  })
})

describe("fit", () => {
  const page = { width: 483, height: 600 }

  test("a small picture keeps its size, never stretched", () => {
    expect(BuffExportPictures.fit({ width: 100, height: 40 }, page)).toEqual({ width: 75, height: 30 })
  })

  test("a wide one narrows to the page, a tall one shortens to it — proportions kept", () => {
    expect(BuffExportPictures.fit({ width: 1288, height: 644 }, page)).toEqual({ width: 483, height: 241.5 })
    expect(BuffExportPictures.fit({ width: 400, height: 1600 }, page)).toEqual({ width: 150, height: 600 })
  })
})

// Картинка шире предела (#1142): её уменьшают и кодируют заново. Кодировщик библиотеки сжимает PNG
// слабо — файл выходил в 1,5–2 раза тяжелее исходника. После него идёт оптимизатор PNG без потерь.
import { expect, test } from "bun:test"
import { Effect } from "effect"
import * as Photon from "@opencode/core/image/photon"

const photon = await import("@silvia-odwyer/photon-node")

/** A drawing-like picture: flat areas, lines and a soft gradient. */
function drawing(width: number, height: number) {
  const raw = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4
      const line = x % 97 === 0 || y % 61 === 0 || (x + y) % 211 === 0
      raw[at] = line ? 20 : 240 - Math.floor((x / width) * 40)
      raw[at + 1] = line ? 20 : 240 - Math.floor((y / height) * 40)
      raw[at + 2] = line ? 20 : 235
      raw[at + 3] = 255
    }
  const image = new photon.PhotonImage(raw, width, height)
  try {
    return image.get_bytes()
  } finally {
    image.free()
  }
}

test("a picture made smaller is re-encoded as a compact PNG, not a heavier one", async () => {
  const source = Buffer.from(drawing(2400, 1200)).toString("base64")
  const limits = { autoResize: true, maxWidth: 2_000, maxHeight: 2_000, maxBase64Bytes: 5 * 1024 * 1024 }
  const normalize = await Effect.runPromise(Photon.make)
  const result = await Effect.runPromise(
    normalize("drawing.png", { uri: "drawing.png", content: source, encoding: "base64", mime: "image/png" }, limits),
  )
  expect(result.mime).toBe("image/png")
  const decoded = photon.PhotonImage.new_from_byteslice(Buffer.from(result.content, "base64"))
  const plain = photon.resize(
    photon.PhotonImage.new_from_byteslice(Buffer.from(source, "base64")),
    2_000,
    1_000,
    photon.SamplingFilter.Lanczos3,
  )
  try {
    expect([decoded.get_width(), decoded.get_height()]).toEqual([2_000, 1_000])
    // Lossless: the same pixels as the library's own encoding of the resized picture.
    expect(Buffer.from(decoded.get_raw_pixels()).equals(Buffer.from(plain.get_raw_pixels()))).toBe(true)
    expect(Buffer.from(result.content, "base64").length).toBeLessThan(plain.get_bytes().length * 0.9)
  } finally {
    decoded.free()
    plain.free()
  }
}, 60_000)

// Владелец 14.12: если наша версия вышла тяжелее файла человека — в чат идёт его файл как есть.
test("a picture our encoding would make heavier goes in as the person's own file", async () => {
  const width = 2400
  const height = 1200
  const raw = new Uint8Array(width * height * 4)
  for (let at = 0; at < raw.length; at++) raw[at] = at % 4 === 3 ? 255 : (Math.imul(at, 2654435761) >>> 24) & 255
  const noise = new photon.PhotonImage(raw, width, height)
  // A grainy photo saved at low quality: any re-encoding at our qualities weighs more.
  const source = Buffer.from(noise.get_bytes_jpeg(10)).toString("base64")
  noise.free()
  const limits = { autoResize: true, maxWidth: 2_000, maxHeight: 2_000, maxBase64Bytes: 5 * 1024 * 1024 }
  const normalize = await Effect.runPromise(Photon.make)
  const content = { uri: "photo.jpg", content: source, encoding: "base64" as const, mime: "image/jpeg" }
  expect(await Effect.runPromise(normalize("photo.jpg", content, limits))).toEqual(content)
  // Over the byte limit the person's file cannot go as is: ours is used.
  const tight = await Effect.runPromise(normalize("photo.jpg", content, { ...limits, maxBase64Bytes: source.length - 1 }))
  expect(tight.content.length).toBeLessThan(source.length)
}, 60_000)

// #1218: телефон присылает JPEG чуть выше предела; его уменьшали и сжимали секунды ради файла,
// который всё равно выбрасывали, — служба всё это время не отвечала никому.
test("a phone's JPEG a little over the size goes in as it is, without the work", async () => {
  const image = photon.PhotonImage.new_from_byteslice(drawing(1179, 2556))
  const source = Buffer.from(image.get_bytes_jpeg(90)).toString("base64")
  image.free()
  const limits = { autoResize: true, maxWidth: 2_000, maxHeight: 2_000, maxBase64Bytes: 5 * 1024 * 1024 }
  const normalize = await Effect.runPromise(Photon.make)
  // Named PNG, as the phone names a screenshot: the bytes decide.
  const content = { uri: "IMG_4754.png", content: source, encoding: "base64" as const, mime: "image/png" }
  expect(await Effect.runPromise(normalize("IMG_4754.png", content, limits))).toEqual(content)
  expect(Photon.keepsJpeg((2000 / 2556) ** 2)).toBe(true)
  expect(Photon.keepsJpeg((2000 / 2868) ** 2)).toBe(true)
  // A 12-megapixel photo may come out lighter: it is still made smaller.
  expect(Photon.keepsJpeg((2000 / 4032) ** 2)).toBe(false)
  expect(Photon.optimisingLoses(1_004_477, 417_015)).toBe(true)
  expect(Photon.optimisingLoses(1_004_477, 900_000)).toBe(false)
}, 60_000)

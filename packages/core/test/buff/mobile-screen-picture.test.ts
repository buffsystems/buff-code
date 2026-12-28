// #1296: a heavy picture for the phone's screen — a light copy in one reply, upright and on white.
import { describe, expect, test } from "bun:test"
import * as Photon from "@silvia-odwyer/photon-node"
import { shareScreen, smallPicture } from "../../src/buff/mobile/api-storage"
import { fileAt, withoutBytes, withSmallPictures } from "../../src/buff/mobile/message-files"
import { shownType } from "../../src/buff/mobile/picture-type"
import { orientationOf, screenPicture } from "../../src/buff/mobile/screen-picture"

type Paint = (x: number, y: number) => readonly [number, number, number, number]
function picture(width: number, height: number, paint: Paint) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(paint(x, y), (y * width + x) * 4)
  return new Photon.PhotonImage(data, width, height)
}
/** The colour of a point, named by its strongest channels. */
function colourAt(image: Photon.PhotonImage, x: number, y: number) {
  const at = (y * image.get_width() + x) * 4
  const [r, g, b] = image.get_raw_pixels().slice(at, at + 3)
  return [r! > 128 ? "r" : "", g! > 128 ? "g" : "", b! > 128 ? "b" : ""].join("")
}
const opened = (made: { base64: string }) => Photon.PhotonImage.new_from_byteslice(Buffer.from(made.base64, "base64"))

/** The JPEG with an EXIF block that says how it is turned. */
function turned(jpeg: Uint8Array, orientation: number, little = false) {
  const u16 = (n: number) => (little ? [n & 255, n >> 8] : [n >> 8, n & 255])
  const u32 = (n: number) => (little ? [...u16(n & 65535), ...u16(n >>> 16)] : [...u16(n >>> 16), ...u16(n & 65535)])
  const tiff = [
    ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...u16(42),
    ...u32(8),
    ...u16(1),
    ...u16(0x0112),
    ...u16(3),
    ...u32(1),
    ...u16(orientation),
    0,
    0,
    ...u32(0),
  ]
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
  return Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe1,
    (body.length + 2) >> 8,
    (body.length + 2) & 255,
    ...body,
    ...jpeg.slice(2),
  ])
}

describe("a picture for the screen", () => {
  test("a large one is made to fit it, light, its proportions kept", async () => {
    const large = picture(3000, 1500, (x, y) => [x & 255, y & 255, (x * y) & 255, 255])
    const made = (await screenPicture(large.get_bytes()))!
    expect(made.mime).toBe("image/jpeg")
    const small = opened(made)
    expect([small.get_width(), small.get_height()]).toEqual([1600, 800])
    expect((made.base64.length * 3) / 4).toBeLessThan(500 * 1024)
  })

  test("a drawing on a transparent ground is drawn on white", async () => {
    const drawing = picture(64, 64, (x) => (x < 32 ? [0, 0, 0, 0] : [0, 0, 0, 255]))
    const small = opened((await screenPicture(drawing.get_bytes()))!)
    expect([colourAt(small, 8, 32), colourAt(small, 56, 32)]).toEqual(["rgb", ""])
  })

  // Red top left, green top right, blue bottom left, white bottom right — as the person sees it.
  const seen = ["r", "g", "b", "rgb"]
  const corners = (image: Photon.PhotonImage) => {
    const [w, h] = [image.get_width(), image.get_height()]
    return [colourAt(image, 8, 8), colourAt(image, w - 9, 8), colourAt(image, 8, h - 9), colourAt(image, w - 9, h - 9)]
  }
  // Where each corner of the stored picture is seen, by its orientation.
  const stored: Record<number, readonly number[]> = {
    1: [0, 1, 2, 3],
    2: [1, 0, 3, 2],
    3: [3, 2, 1, 0],
    4: [2, 3, 0, 1],
    5: [0, 2, 1, 3],
    6: [1, 3, 0, 2],
    7: [3, 1, 2, 0],
    8: [2, 0, 3, 1],
  }
  const rgba: Record<string, readonly [number, number, number, number]> = {
    r: [255, 0, 0, 255],
    g: [0, 255, 0, 255],
    b: [0, 0, 255, 255],
    rgb: [255, 255, 255, 255],
  }
  for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8])
    test(`a photo turned by its EXIF (${orientation}) stands upright`, async () => {
      const lies = stored[orientation]!.map((corner) => seen[corner]!)
      const [w, h] = orientation >= 5 ? [64, 96] : [96, 64]
      const photo = picture(w!, h!, (x, y) => rgba[lies[(y < h! / 2 ? 0 : 2) + (x < w! / 2 ? 0 : 1)]!]!)
      const jpeg = turned(photo.get_bytes_jpeg(95), orientation, orientation % 2 === 0)
      expect(orientationOf(jpeg)).toBe(orientation)
      const small = opened((await screenPicture(jpeg))!)
      expect([small.get_width(), small.get_height()]).toEqual([96, 64])
      expect(corners(small)).toEqual(seen)
    })

  test("the chat's small preview of a turned photo stands upright too", async () => {
    const photo = picture(96, 64, (x, y) => rgba[["g", "rgb", "r", "b"][(y < 32 ? 0 : 2) + (x < 48 ? 0 : 1)]!]!)
    const data = Buffer.from(turned(photo.get_bytes_jpeg(95), 6)).toString("base64")
    const made = (await smallPicture("turned", { name: "a.jpg", mime: "image/jpeg" }, async () => data))!
    const small = opened(made)
    expect([small.get_width(), small.get_height()]).toEqual([64, 96])
    expect(corners(small)).toEqual(seen)
  })

  test("what is no picture, or a broken one, has no copy", async () => {
    expect(await screenPicture(Buffer.from("<svg/>"))).toBeUndefined()
    const jpeg = picture(8, 8, () => [1, 2, 3, 255]).get_bytes_jpeg(80)
    for (const cut of [0, 2, 5, 20, 40]) {
      expect(orientationOf(turned(jpeg, 6).slice(0, cut))).toBeGreaterThanOrEqual(1)
      expect(await screenPicture(turned(jpeg, 6).slice(0, cut))).toBeUndefined()
    }
  })
})

describe("what counts as a picture", () => {
  test("a drawing called image/… is a document; a picture few can draw is copied at any size", async () => {
    expect(["image/vnd.dxf", "image/vnd.dwg", "image/vnd.adobe.photoshop"].map(shownType)).toEqual([
      "application/vnd.dxf",
      "application/vnd.dwg",
      "application/vnd.adobe.photoshop",
    ])
    for (const mime of [
      "image/png",
      "image/svg+xml",
      "image/heic",
      "image/tiff",
      "model/step",
      "text/plain; charset=utf-8",
    ])
      expect(shownType(mime)).toBe(mime)
    const small = picture(40, 30, () => [250, 0, 0, 255]).get_bytes_jpeg(80)
    const copyOf = (mime: string) => shareScreen(mime, { file: { mime, size: small.length }, bytes: small })
    expect((await copyOf("image/tiff"))?.mime).toBe("image/jpeg")
    expect(await copyOf("image/jpeg")).toBeUndefined()
    expect(await copyOf("model/step")).toBeUndefined()
  })

  test("a shared picture rewritten on the disk is shown as it is now", async () => {
    const copyOf = (color: number[]) => {
      const bytes = picture(40, 30, () => color as [number, number, number, number]).get_bytes_jpeg(80)
      return shareScreen("ses\nx.tiff", { file: { mime: "image/tiff", size: bytes.length }, bytes })
    }
    const [red, blue] = [await copyOf([250, 0, 0, 255]), await copyOf([0, 0, 250, 255])]
    expect(Buffer.from(red!.bytes).equals(Buffer.from(blue!.bytes))).toBe(false)
  })

  test("a drawing in a message is a card, not a picture that never comes", async () => {
    const message = { id: "m", files: [{ name: "plate.dxf", mime: "image/vnd.dxf", data: "AAAA" }] }
    const card = { name: "plate.dxf", mime: "application/vnd.dxf", size: 3, withheld: true }
    expect(await withSmallPictures("k", message, {} as never)).toEqual({ id: "m", files: [card] })
    expect(withoutBytes(message)).toEqual({ id: "m", files: [card] })
    expect(fileAt(message, 0).mime).toBe("application/vnd.dxf")
  })
})

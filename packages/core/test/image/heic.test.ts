// #1208: a photo straight from an iPhone is HEIC. The engine tells it by its bytes and hands the
// model a JPEG; the fixture is a red-to-blue gradient of 640×480.
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { readFile } from "node:fs/promises"
import path from "node:path"
import * as Heic from "@opencode/core/image/heic"
import * as Photon from "@opencode/core/image/photon"
import { Mime } from "@opencode/core/mime"

const photon = await import("@silvia-odwyer/photon-node")
const file = await readFile(path.join(import.meta.dir, "..", "fixtures", "image", "small.heic"))
const limits = { autoResize: true, maxWidth: 2_000, maxHeight: 2_000, maxBase64Bytes: 5 * 1024 * 1024 }

const normalize = async (bytes: Uint8Array, own = limits) => {
  const run = await Effect.runPromise(Photon.make)
  const content = Buffer.from(bytes).toString("base64")
  return Effect.runPromise(run("a", { uri: "a", content, encoding: "base64", mime: "image/heic" }, own))
}

const ftyp = (...brands: string[]) => {
  const text = `ftyp${brands[0]}\0\0\0\0${brands.slice(1).join("")}`
  const bytes = Buffer.alloc(4 + text.length + 8)
  bytes.writeUInt32BE(4 + text.length)
  bytes.write(text, 4, "latin1")
  return bytes
}

test("a HEIC is told by its bytes, an AVIF and a video are not taken for one", () => {
  expect(Mime.detect(file)).toBe("image/heic")
  expect(Mime.detect(ftyp("mif1", "mif1", "heic"))).toBe("image/heic")
  expect(Mime.detect(ftyp("avif", "mif1", "miaf"))).toBe("image/avif")
  expect(Mime.detect(ftyp("isom", "isom", "mp42"))).toBe("application/octet-stream")
})

describe("normalize", () => {
  test("makes a JPEG of the same size and colours", async () => {
    const made = await normalize(file)
    expect(made.mime).toBe("image/jpeg")
    const bytes = Buffer.from(made.content, "base64")
    expect(Mime.detect(bytes)).toBe("image/jpeg")
    const image = photon.PhotonImage.new_from_byteslice(bytes)
    try {
      expect([image.get_width(), image.get_height()]).toEqual([640, 480])
      const pixels = image.get_raw_pixels()
      const [top, bottom] = [pixels.subarray(0, 3), pixels.subarray(-4, -1)]
      expect(top[0]).toBeGreaterThan(200)
      expect(top[2]).toBeLessThan(60)
      expect(bottom[0]).toBeLessThan(60)
      expect(bottom[2]).toBeGreaterThan(200)
    } finally {
      image.free()
    }
  })

  test("fits the limits", async () => {
    const made = await normalize(file, { ...limits, maxWidth: 200, maxHeight: 200 })
    const image = photon.PhotonImage.new_from_byteslice(Buffer.from(made.content, "base64"))
    try {
      expect([image.get_width(), image.get_height()]).toEqual([200, 150])
    } finally {
      image.free()
    }
  })

  test("a JPEG that is only named a HEIC stays as it is", async () => {
    const jpeg = Buffer.from((await normalize(file)).content, "base64")
    expect(Buffer.from((await normalize(jpeg)).content, "base64").equals(jpeg)).toBe(true)
  })

  test("a broken HEIC is refused as undecodable", async () => {
    await expect(normalize(file.subarray(0, 700))).rejects.toThrow("could not be decoded")
  })
})

test("reduce takes the mean of each square and never goes below the limits", () => {
  const data = new Uint8Array(5 * 4 * 4).map((_, index) => (index % 4 === 3 ? 255 : Math.floor((index / 4) % 5) * 10))
  const small = Heic.reduce({ data, width: 5, height: 4 }, 2, 2)
  expect([small.width, small.height]).toEqual([2, 2])
  expect([...small.data.subarray(0, 8)]).toEqual([5, 5, 5, 255, 25, 25, 25, 255])
  const source = { data, width: 5, height: 4 }
  expect(Heic.reduce(source, 3, 3)).toBe(source)
})

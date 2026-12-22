/// <reference path="./libheif.d.ts" />
import type * as PhotonNode from "@silvia-odwyer/photon-node"

/**
 * Buff (#1208): a photo straight from an iPhone is HEIC — a format no model reads, no browser but
 * Safari draws and the resizer does not know. It is decoded by libheif (wasm, LGPL-3.0; the notice
 * ships beside the binary, script/licenses.ts) and goes on as an ordinary JPEG.
 */
export const JPEG_QUALITY = 90

export interface Pixels {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}

interface HeifImage {
  get_width(): number
  get_height(): number
  is_primary(): boolean
  display(target: { data: Uint8ClampedArray; width: number; height: number }, done: (result: unknown) => void): void
  free(): void
}

interface LibHeif {
  readonly ready?: Promise<unknown>
  readonly HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] }
}

/** Loads the decoder; its wasm is inside the module, so a compiled binary carries it whole. */
export const load = async (): Promise<(bytes: Uint8Array) => Promise<Pixels>> => {
  const module: { default: () => LibHeif | Promise<LibHeif> } = await import("libheif-js/libheif-wasm/libheif-bundle.mjs")
  const lib = await module.default()
  await lib.ready
  return async (bytes) => {
    const images = new lib.HeifDecoder().decode(bytes)
    try {
      const image = images.find((item) => item.is_primary()) ?? images[0]
      if (!image) throw new Error("no picture in the file")
      const width = image.get_width()
      const height = image.get_height()
      const target = { data: new Uint8ClampedArray(width * height * 4), width, height }
      await new Promise<void>((resolve, reject) =>
        image.display(target, (result) => (result ? resolve() : reject(new Error("the picture could not be decoded")))),
      )
      return { data: new Uint8Array(target.data.buffer), width, height }
    } finally {
      images.forEach((image) => image.free())
    }
  }
}

/**
 * The picture made a whole number of times smaller, each pixel the mean of the square it stands for,
 * while it stays no smaller than the limits: a 48-megapixel photo takes 195 MB as pixels, and the
 * resizer would copy all of it.
 */
export const reduce = (source: Pixels, maxWidth: number, maxHeight: number): Pixels => {
  const factor = Math.floor(Math.max(source.width / maxWidth, source.height / maxHeight))
  if (factor < 2) return source
  const width = Math.floor(source.width / factor)
  const height = Math.floor(source.height / factor)
  const data = new Uint8Array(width * height * 4)
  const area = factor * factor
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let red = 0
      let green = 0
      let blue = 0
      let alpha = 0
      for (let dy = 0; dy < factor; dy++) {
        let at = ((y * factor + dy) * source.width + x * factor) * 4
        for (let dx = 0; dx < factor; dx++, at += 4) {
          red += source.data[at]!
          green += source.data[at + 1]!
          blue += source.data[at + 2]!
          alpha += source.data[at + 3]!
        }
      }
      const to = (y * width + x) * 4
      data[to] = red / area
      data[to + 1] = green / area
      data[to + 2] = blue / area
      data[to + 3] = alpha / area
    }
  return { data, width, height }
}

/** The pixels as a JPEG; with a `box` — made to fit it. */
export const toJpeg = (
  source: Pixels,
  photon: typeof PhotonNode,
  box?: { readonly maxWidth: number; readonly maxHeight: number },
): Uint8Array => {
  const pixels = box ? reduce(source, box.maxWidth, box.maxHeight) : source
  const scale = box ? Math.min(1, box.maxWidth / pixels.width, box.maxHeight / pixels.height) : 1
  const image = new photon.PhotonImage(pixels.data, pixels.width, pixels.height)
  try {
    if (scale === 1) return image.get_bytes_jpeg(JPEG_QUALITY)
    const width = Math.max(1, Math.round(pixels.width * scale))
    const height = Math.max(1, Math.round(pixels.height * scale))
    const small = photon.resize(image, width, height, photon.SamplingFilter.Lanczos3)
    try {
      return small.get_bytes_jpeg(JPEG_QUALITY)
    } finally {
      small.free()
    }
  } finally {
    image.free()
  }
}

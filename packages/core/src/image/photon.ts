import photonWasm from "#photon-wasm"
import { Effect } from "effect"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { FileSystem } from "../filesystem.js"
import { DecodeError, ResizerUnavailableError, SizeError, type Limits } from "../image.js"
import * as Mime from "../mime.js"
import * as Heic from "./heic.js"
import * as PngOptimize from "./png-optimize.js"

const JPEG_QUALITIES = [80, 85, 70, 55, 40]

/**
 * Buff (#1218): a lossless copy of a JPEG that keeps this share of its pixels comes out no
 * lighter than the JPEG — a phone's screenshot at 61 % of them weighed 1.7 times more.
 */
const JPEG_AREA_KEPT = 0.4
/** The PNG optimiser leaves at least this share of a JPEG's lossless copy (72 % on a screenshot). */
const OPTIMISED_AT_LEAST = 0.6

/**
 * Buff (#1218): whether the person's JPEG goes in as it is, told before the work: ours would be
 * thrown away as the heavier one (#1142) after seconds in which the service answers nobody.
 */
export const keepsJpeg = (area: number): boolean => area >= JPEG_AREA_KEPT

/** The same, once the lossless copy is there and only its optimising — the longest step — is left. */
export const optimisingLoses = (png: number, jpeg: number): boolean => png * OPTIMISED_AT_LEAST >= jpeg

/** Buff (#1296): the library itself — a picture for the phone's screen is made with it directly. */
// A runtime without a photon wasm artifact (#photon-wasm resolves to the
// empty string on workerd) has no resizer, by declaration: fail typed
// before touching URLs or module loading. The path resolution and import
// for runtimes that DO have an artifact stay inside the guard too — a
// throw outside it (workerd's undefined import.meta.url was one) is a
// defect that escapes the ResizerUnavailableError handling and turns any
// image-bearing prompt into a 500 instead of degrading to passthrough.
export const load =
  photonWasm === ""
    ? Effect.fail(new ResizerUnavailableError())
    : Effect.tryPromise({
        try: async () => {
          ;(
            globalThis as typeof globalThis & { __OPENCODE_PHOTON_WASM_PATH?: string }
          ).__OPENCODE_PHOTON_WASM_PATH = path.isAbsolute(photonWasm)
            ? photonWasm
            : fileURLToPath(new URL(photonWasm, import.meta.url))
          return await import("@silvia-odwyer/photon-node")
        },
        catch: () => new ResizerUnavailableError(),
      })

export const make = Effect.gen(function* () {
  const loadPhoton = yield* Effect.cached(load)
  const loadOptimizer = yield* Effect.cached(Effect.promise(PngOptimize.load))
  // A decoder that does not load refuses the one photo, not every picture.
  const loadHeic = yield* Effect.cached(Effect.tryPromise({ try: Heic.load, catch: () => new ResizerUnavailableError() }))
  return Effect.fn("Image.Photon.normalize")(function* (
    resource: string,
    given: FileSystem.Content & { readonly encoding: "base64" },
    limits: Readonly<Limits>,
  ) {
    const photon = yield* loadPhoton
    const optimizePng = yield* loadOptimizer
    const bytesGiven = Buffer.from(given.content, "base64")
    // Buff (#1208): by the bytes — a phone names a JPEG «heic» and the other way round.
    const content =
      Mime.detect(bytesGiven) !== Mime.HEIC
        ? given
        : yield* Effect.gen(function* () {
            const decode = yield* loadHeic
            return yield* Effect.tryPromise({
              try: async () => {
                const jpeg = Heic.toJpeg(await decode(bytesGiven), photon, limits.autoResize ? limits : undefined)
                return { ...given, content: Buffer.from(jpeg).toString("base64"), mime: "image/jpeg" }
              },
              catch: () => new DecodeError({ resource }),
            })
          })
    const own = Buffer.from(content.content, "base64")
    const decoded = yield* Effect.try({
      try: () => photon.PhotonImage.new_from_byteslice(own),
      catch: () => new DecodeError({ resource }),
    })
    try {
      const width = decoded.get_width()
      const height = decoded.get_height()
      const bytes = Buffer.byteLength(content.content, "utf-8")
      if (width <= limits.maxWidth && height <= limits.maxHeight && bytes <= limits.maxBase64Bytes) return content
      if (!limits.autoResize)
        return yield* new SizeError({
          resource,
          width,
          height,
          bytes,
          maxWidth: limits.maxWidth,
          maxHeight: limits.maxHeight,
          maxBytes: limits.maxBase64Bytes,
        })
      const scale = Math.min(1, limits.maxWidth / width, limits.maxHeight / height)
      // Over the byte limit it cannot go as it is, whatever ours weighs.
      const jpeg = bytes <= limits.maxBase64Bytes && Mime.detect(own) === "image/jpeg"
      if (jpeg && keepsJpeg(scale * scale)) return content
      const sizes = Array.from({ length: 32 }).reduce<Array<{ width: number; height: number }>>((acc) => {
        const previous = acc.at(-1) ?? {
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
        }
        const next =
          acc.length === 0
            ? previous
            : {
                width: previous.width === 1 ? 1 : Math.max(1, Math.floor(previous.width * 0.75)),
                height: previous.height === 1 ? 1 : Math.max(1, Math.floor(previous.height * 0.75)),
              }
        return acc.some((item) => item.width === next.width && item.height === next.height) ? acc : [...acc, next]
      }, [])
      for (const size of sizes) {
        const resized = photon.resize(decoded, size.width, size.height, photon.SamplingFilter.Lanczos3)
        try {
          const encoders: Array<readonly [mime: string, encode: () => Uint8Array]> = [
            [
              "image/png",
              () => {
                const png = resized.get_bytes()
                return jpeg && optimisingLoses(png.length, own.length) ? png : optimizePng(png)
              },
            ],
            ...JPEG_QUALITIES.map((quality) => ["image/jpeg", () => resized.get_bytes_jpeg(quality)] as const),
          ]
          for (const [mime, encode] of encoders) {
            const candidate = encode()
            // Base64 uses four bytes per three input bytes, including padding.
            const size = Math.ceil(candidate.length / 3) * 4
            if (size > limits.maxBase64Bytes) continue
            // Ours came out no lighter than the person's file (#1142): theirs goes in as it is.
            if (size >= bytes && bytes <= limits.maxBase64Bytes) return content
            return {
              ...content,
              content: Buffer.from(candidate).toString("base64"),
              encoding: "base64" as const,
              mime,
            }
          }
        } finally {
          resized.free()
        }
      }
      return yield* new SizeError({
        resource,
        width,
        height,
        bytes,
        maxWidth: limits.maxWidth,
        maxHeight: limits.maxHeight,
        maxBytes: limits.maxBase64Bytes,
      })
    } finally {
      decoded.free()
    }
  })
})

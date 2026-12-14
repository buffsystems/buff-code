import oxipngWasm from "#oxipng-wasm"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Buff (#1142): the resizer's own PNG encoder compresses weakly — a picture made a little smaller
 * came out 1.5–2 times heavier than the file it was read from. Its output goes through a lossless
 * PNG optimiser (oxipng): the same pixels in about a third fewer bytes, for a second or so of work
 * on a full-size picture. Level 2 is the optimiser's default; higher levels cost several times the
 * time for no gain on such pictures.
 */
const LEVEL = 2

export type Optimize = (png: Uint8Array) => Uint8Array

const unchanged: Optimize = (png) => png

/** Loads the optimiser once; a runtime without its wasm gets PNGs back as they were. */
export const load = async (): Promise<Optimize> => {
  if (oxipngWasm === "") return unchanged
  try {
    const file = path.isAbsolute(oxipngWasm) ? oxipngWasm : fileURLToPath(new URL(oxipngWasm, import.meta.url))
    const codec = await import("@jsquash/oxipng/codec/pkg/squoosh_oxipng.js")
    codec.initSync(await readFile(file))
    return (png) => {
      try {
        const optimised = codec.optimise(png, LEVEL, false, false)
        return optimised.length < png.length ? optimised : png
      } catch {
        return png
      }
    }
  } catch {
    return unchanged
  }
}

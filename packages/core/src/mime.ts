export * as Mime from "./mime.js"

/** Buff (#1208): HEIC and HEIF photos, by their bytes; the engine turns them into JPEG. */
export const HEIC = "image/heic"

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"])

/** The brands of an ISO media file («ftyp»): the main one, then the compatible ones. */
function isoBrands(bytes: Uint8Array): string[] {
  if (!startsWith(bytes.subarray(4), [0x66, 0x74, 0x79, 0x70])) return []
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0)
  const text = new TextDecoder("latin1").decode(bytes.subarray(8, Math.min(size, 256, bytes.length)))
  // The four characters after the main brand are its version.
  return (text.match(/.{4}/gs) ?? []).filter((_, index) => index !== 1)
}

export function detect(bytes: Uint8Array) {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png"
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg"
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif"
  if (startsWith(bytes, [0x42, 0x4d])) return "image/bmp"
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50]))
    return "image/webp"
  const brands = isoBrands(bytes)
  if (brands[0] === "avif" || brands[0] === "avis") return "image/avif"
  // Buff (#1208): a phone's photo. «mif1» only says «a picture inside»: the brands after it say which.
  if (brands.some((brand) => HEIC_BRANDS.has(brand))) return HEIC
  return isText(bytes) ? "text/plain" : "application/octet-stream"
}

function startsWith(bytes: Uint8Array, prefix: number[]) {
  return prefix.every((value, index) => bytes[index] === value)
}

function isText(bytes: Uint8Array) {
  if (bytes.length === 0) return true
  if (bytes.includes(0)) return false
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true })
  } catch {
    return false
  }
  const controls = bytes.reduce((count, byte) => count + Number(byte < 9 || (byte > 13 && byte < 32)), 0)
  return controls / bytes.length <= 0.3
}

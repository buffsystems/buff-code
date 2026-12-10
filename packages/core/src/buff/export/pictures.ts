export * as BuffExportPictures from "./pictures.js"

/**
 * Картинки в PDF-выгрузке чата (#1122): движок PDF встраивает PNG и JPEG; размер в точках — из
 * размера картинки, без растяжения маленьких и в пределах страницы. Pure.
 */

export const EMBEDDED = new Set(["image/png", "image/jpeg"])

export interface Size {
  readonly width: number
  readonly height: number
}

/** Размер PNG (заголовок IHDR) или JPEG (первый кадр SOF) в пикселях; другое — undefined. */
export function sizeOf(bytes: Uint8Array): Size | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47)
    return { width: view.getUint32(16), height: view.getUint32(20) }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return undefined
  let at = 2
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined
    const marker = bytes[at + 1]!
    const length = view.getUint16(at + 2)
    // SOF0–SOF15, кроме DHT (C4), JPG (C8) и DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) }
    at += 2 + length
  }
  return undefined
}

/** Размер на странице: пиксель — ¾ точки, не шире `width` и не выше `height` страницы. */
export function fit(size: Size, page: Size): Size {
  const natural = { width: size.width * 0.75, height: size.height * 0.75 }
  const scale = Math.min(1, page.width / natural.width, page.height / natural.height)
  return { width: natural.width * scale, height: natural.height * scale }
}

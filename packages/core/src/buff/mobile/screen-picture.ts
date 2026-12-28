// Buff (#1296): картинка размером с экран телефона. Рендер или чертёж на восемь мегабайт телефону
// нужен целиком, только когда его приближают или сохраняют, а увидеть его человек хочет сразу: копия
// в двести килобайт приходит за секунду там, где сам файл едет полминуты.
import type * as PhotonNode from "@silvia-odwyer/photon-node"
import { Effect } from "effect"
import * as Heic from "../../image/heic.js"
import * as Photon from "../../image/photon.js"
import * as Mime from "../../mime.js"

/** Длинная сторона копии: резче экрана телефона, с запасом на первое приближение. */
const SIDE = 1600
/** Копия весит не больше — она идёт одним ответом канала; за качеством телефон берёт сам файл. */
const BYTES = 400 * 1024
const SCREEN = { side: SIDE, bytes: BYTES }
const QUALITIES = [82, 70, 55, 40]
/** Файл легче этого копия не ускорит: он и сам приходит одним ответом. */
export const SCREEN_WORTH = 512 * 1024

/** Поворот снимка по EXIF (1–8); 1 — как лежит. Копия EXIF не несёт, поэтому поворачиваются сами точки. */
export function orientationOf(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return 1
  for (let at = 2; at + 4 <= bytes.length; ) {
    const marker = view.getUint16(at)
    const length = view.getUint16(at + 2)
    if (marker >> 8 !== 0xff || marker === 0xffda || length < 2) return 1
    const tiff = at + 10
    if (marker === 0xffe1 && tiff + 8 <= bytes.length && view.getUint32(at + 4) === 0x45786966) {
      const little = view.getUint16(tiff) === 0x4949
      const first = tiff + view.getUint32(tiff + 4, little)
      if (first + 2 > bytes.length) return 1
      const count = view.getUint16(first, little)
      for (let entry = first + 2; entry < first + 2 + count * 12 && entry + 12 <= bytes.length; entry += 12)
        if (view.getUint16(entry, little) === 0x0112) {
          const turned = view.getUint16(entry + 8, little)
          return turned >= 1 && turned <= 8 ? turned : 1
        }
      return 1
    }
    at += 2 + length
  }
  return 1
}

type Library = typeof PhotonNode
type Image = PhotonNode.PhotonImage

/** Точки изображения, повёрнутые по EXIF, на белом: у JPEG нет прозрачности, а чертёж часто на прозрачном. */
function upright(photon: Library, image: Image, turn: number): Image {
  const [w, h] = [image.get_width(), image.get_height()]
  const from = new Uint32Array(image.get_raw_pixels().slice().buffer)
  const across = turn >= 5
  const [width, height] = across ? [h, w] : [w, h]
  const to = new Uint32Array(from.length)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [mx, my] = [w - 1 - x, h - 1 - y]
      const [nx, ny] =
        turn === 2 ? [mx, y] : turn === 3 ? [mx, my] : turn === 4 ? [x, my]
        : turn === 5 ? [y, x] : turn === 6 ? [my, x] : turn === 7 ? [my, mx] : turn === 8 ? [y, mx]
        : [x, y]
      const pixel = from[y * w + x]!
      const alpha = pixel >>> 24
      const over = (shift: number) => Math.round((((pixel >>> shift) & 255) * alpha + 255 * (255 - alpha)) / 255) << shift
      to[ny * width + nx] = alpha === 255 ? pixel : (0xff000000 | over(16) | over(8) | over(0)) >>> 0
    }
  return new photon.PhotonImage(new Uint8Array(to.buffer), width, height)
}

/** Копия не длиннее `side` и не тяжелее `most`; undefined — такую картинку не разобрать (SVG). */
export async function screenPicture(bytes: Uint8Array, { side, bytes: most } = SCREEN): Promise<{ mime: string; base64: string } | undefined> {
  const photon = await Effect.runPromise(Photon.load).catch(() => undefined)
  if (!photon) return undefined
  const jpegOf = (jpeg: Uint8Array) => ({ mime: "image/jpeg", base64: Buffer.from(jpeg).toString("base64") })
  const made: Image[] = []
  const keep = (image: Image) => (made.push(image), image)
  try {
    // Снимок iPhone: Android его не рисует вовсе, поворот в нём уже учтён разбором.
    if (Mime.detect(bytes) === Mime.HEIC)
      return jpegOf(Heic.toJpeg(await (await Heic.load())(bytes), photon, { maxWidth: side, maxHeight: side }))
    const whole = keep(photon.PhotonImage.new_from_byteslice(bytes))
    const [w, h] = [whole.get_width(), whole.get_height()]
    const scale = Math.min(1, side / Math.max(w, h))
    const small =
      scale === 1
        ? whole
        : keep(photon.resize(whole, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), photon.SamplingFilter.Triangle))
    const right = keep(upright(photon, small, orientationOf(bytes)))
    for (const quality of QUALITIES) {
      const jpeg = right.get_bytes_jpeg(quality)
      if (jpeg.length <= most || quality === QUALITIES.at(-1)) return jpegOf(jpeg)
    }
  } catch {
    return undefined
  } finally {
    for (const image of made) image.free()
  }
}

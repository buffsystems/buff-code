export * as OfficeLibreOffice from "./libreoffice.js"

import { existsSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { OfficeServer } from "./server.js"

/**
 * LibreOffice — только если он уже стоит на машине (#1118: ничего не ставим). Он нужен одному:
 * отрисовать страницы или слайды картинками, чтобы модель увидела вёрстку глазами.
 */

const PLACES: Record<string, readonly string[]> = {
  darwin: ["/Applications/LibreOffice.app/Contents/MacOS/soffice"],
  win32: [
    "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
    "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
  ],
}

/** Где лежит soffice: на PATH или в обычном месте установки; нет — `undefined`. */
export function find(): string | undefined {
  return Bun.which("soffice") ?? Bun.which("libreoffice") ?? PLACES[process.platform]?.find((item) => existsSync(item))
}

/** Растеризатор PDF из Poppler (тоже только если уже есть). */
export function rasterizer(): string | undefined {
  return Bun.which("pdftoppm") ?? undefined
}

export type Preview =
  | { readonly kind: "images"; readonly images: OfficeServer.Image[] }
  | { readonly kind: "pdf"; readonly pdf: string }
  | { readonly kind: "missing"; readonly what: "libreoffice" }

/**
 * Отрисовать файл: LibreOffice делает PDF (рядом с файлом, `<имя>.preview.pdf`), Poppler — PNG
 * страниц. Без Poppler остаётся PDF; без LibreOffice — ничего.
 */
export async function preview(file: string, pages: readonly number[] | undefined): Promise<Preview> {
  const soffice = find()
  if (!soffice) return { kind: "missing", what: "libreoffice" }
  const work = await mkdtemp(path.join(tmpdir(), "buff-office-"))
  try {
    const profile = pathToFileURL(path.join(work, "profile")).href
    await exec([
      soffice,
      `-env:UserInstallation=${profile}`,
      "--headless",
      "--norestore",
      "--convert-to",
      "pdf",
      "--outdir",
      work,
      file,
    ])
    const produced = path.join(work, `${path.parse(file).name}.pdf`)
    if (!existsSync(produced)) throw new Error("LibreOffice produced no PDF for this file.")
    const poppler = rasterizer()
    if (!poppler) {
      const kept = path.join(path.dirname(file), `${path.parse(file).name}.preview.pdf`)
      await Bun.write(kept, Bun.file(produced))
      return { kind: "pdf", pdf: kept }
    }
    const images: OfficeServer.Image[] = []
    const wanted = pages?.length ? pages : undefined
    const ranges = wanted ? wanted.map((page) => ["-f", String(page), "-l", String(page)]) : [[]]
    for (const range of ranges) await exec([poppler, "-png", "-r", "80", ...range, produced, path.join(work, "page")])
    const names = (await readdir(work)).filter((name) => name.startsWith("page") && name.endsWith(".png")).toSorted()
    for (const name of names) images.push({ data: await readFile(path.join(work, name)), mime: "image/png" })
    return { kind: "images", images }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

async function exec(command: string[]) {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
  if (code !== 0) throw new Error(`${path.basename(command[0])} failed (exit ${code}): ${stderr.trim()}`)
}

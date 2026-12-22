import { copyFile, mkdir, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"

// Buff (#1208): декодер HEIC (libheif) под LGPL-3.0 вшит в бинарь; текст лицензии и сведения об исходниках
// лежат рядом, в `buff-plugins/licenses/` — этот каталог установка и окно переносят вместе с бинарём.
const core = createRequire(path.resolve(import.meta.dirname, "..", "..", "core", "package.json"))

export function notice(version: string): string {
  return [
    "# libheif in Buff Code",
    "",
    `Buff Code reads HEIC photos with libheif-js ${version}, an unmodified WebAssembly build of libheif`,
    "(https://github.com/strukturag/libheif) that includes libde265 (https://github.com/strukturag/libde265).",
    "Both are free software under the GNU Lesser General Public License, version 3; see LICENSE.",
    "",
    "Sources of the build: https://github.com/catdad-experiments/libheif-js.",
    "Buff Code itself is under the MIT License; its sources are at https://github.com/buffsystems/buff-code.",
    "To use another build of the library, change libheif-js in packages/core/package.json there and rebuild.",
    "",
  ].join("\n")
}

/** Кладёт лицензии вшитых библиотек в `<bin>/buff-plugins/licenses`. */
export async function bundleLicenses(bin: string) {
  const installed = path.dirname(core.resolve("libheif-js/package.json"))
  const destination = path.join(bin, "buff-plugins", "licenses", "libheif")
  await rm(destination, { recursive: true, force: true })
  await mkdir(destination, { recursive: true })
  await copyFile(path.join(installed, "libheif-wasm", "LICENSE"), path.join(destination, "LICENSE"))
  const { version } = (await Bun.file(path.join(installed, "package.json")).json()) as { version: string }
  await Bun.write(path.join(destination, "NOTICE.md"), notice(version))
}

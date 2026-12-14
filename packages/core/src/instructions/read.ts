export * as InstructionRead from "./read.js"

import { lstat, readFile, readlink, realpath, stat } from "node:fs/promises"
import { dirname, resolve, sep } from "path"
import { InstructionFiles } from "./files.js"

/**
 * Buff (#1137): чтение одного файла инструкций с диска — со всеми отказами в одном месте.
 *   - ссылка на сетевой путь не разыменовывается вовсе;
 *   - ссылка, ведущая за пределы проекта, — внешний файл: без разрешения не читается;
 *   - файл из списка исключений не читается;
 *   - файл больше предела пропускается, и об этом есть предупреждение;
 *   - блочные HTML-комментарии из содержимого убраны.
 */
export interface Options {
  /** Каталоги, внутри которых ссылке можно следовать; не заданы — куда угодно (файл пользователя). */
  readonly within?: readonly string[]
  readonly excluded: (path: string, real?: string) => boolean
  readonly maxFileBytes: number
  /** Внешние файлы, которые человек разрешил читать. */
  readonly approved?: (real: string) => boolean
}

export type Skipped = "missing" | "network" | "external" | "excluded" | "too-large"

export type Result =
  | { readonly path: string; readonly real: string; readonly content: string }
  | { readonly path: string; readonly skipped: Skipped; readonly real?: string; readonly bytes?: number }

export const isRead = (result: Result): result is Extract<Result, { content: string }> => "content" in result

const inside = (directory: string, path: string) => path === directory || path.startsWith(directory + sep)

export async function read(path: string, options: Options): Promise<Result> {
  const info = await lstat(path).catch(() => undefined)
  if (!info) return { path, skipped: "missing" }
  if (info.isSymbolicLink()) {
    const target = await readlink(path).catch(() => undefined)
    if (target === undefined) return { path, skipped: "missing" }
    if (InstructionFiles.networkPath(target) || InstructionFiles.networkPath(resolve(dirname(path), target)))
      return { path, skipped: "network" }
  }
  const real = await realpath(path).catch(() => undefined)
  if (real === undefined) return { path, skipped: "missing" }
  if (options.excluded(path, real)) return { path, real, skipped: "excluded" }
  if (info.isSymbolicLink() && options.within && !options.within.some((directory) => inside(directory, real)))
    if (!options.approved?.(real)) return { path, real, skipped: "external" }
  const size = (await stat(real).catch(() => undefined))?.size
  if (size === undefined) return { path, skipped: "missing" }
  if (size > options.maxFileBytes) return { path, real, skipped: "too-large", bytes: size }
  const text = await readFile(real, "utf8").catch(() => undefined)
  if (text === undefined) return { path, skipped: "missing" }
  return { path, real, content: InstructionFiles.stripComments(text) }
}

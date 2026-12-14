export * as InstructionImports from "./imports.js"

import { dirname, join, resolve } from "path"

/**
 * Buff (#1137): импорты в файлах инструкций. `@путь` в тексте файла подключает другой файл: его
 * содержимое идёт модели отдельным разделом сразу за тем, кто его подключил.
 *   - путь — относительно файла, где он написан; `~/` — из дома пользователя; абсолютный — как есть;
 *   - внутри блока кода и внутри `обратных кавычек` это просто текст;
 *   - путь кончается на первом пробеле, если пробел не экранирован (`\ `); путь в кавычках не подключается;
 *   - подключённый файл может подключать дальше — не глубже предела; круг обрывается;
 *   - файл за пределами проекта не читается, пока человек не разрешил внешние файлы для проекта.
 */
const FENCE = /^ {0,3}(```|~~~)/
const IMPORT = /(^|[\s(])@((?:\\ |[^\s`'"])+)/g

/** Пути, которые подключает текст файла `file`, по порядку, без повторов. */
export function references(text: string, file: string, home: string): string[] {
  const found: string[] = []
  let fence: string | undefined
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line)?.[1]
    if (mark && (fence === undefined || fence === mark)) {
      fence = fence === undefined ? mark : undefined
      continue
    }
    if (fence !== undefined) continue
    // Код в строке — не импорт.
    for (const match of line.replace(/`[^`]*`/g, " ").matchAll(IMPORT)) {
      const raw = match[2]!.replaceAll("\\ ", " ").replace(/[.,;:!?)]+$/, "")
      if (!raw) continue
      const path = raw.startsWith("~/") ? join(home, raw.slice(2)) : resolve(dirname(file), raw)
      if (!found.includes(path)) found.push(path)
    }
  }
  return found
}

export interface Source {
  readonly path: string
  readonly real: string
  readonly content: string
}

export interface Imported extends Source {
  /** Кто подключил. */
  readonly from: string
}

export interface Options {
  /** Прочитать файл; нет его или читать нельзя — ничего. */
  readonly read: (path: string) => Promise<{ readonly real: string; readonly content: string } | undefined>
  readonly home: string
  /** Сколько переходов от исходного файла. */
  readonly depth: number
  /** Файл вне проекта. */
  readonly external: (path: string) => boolean
  /** Человек разрешил внешние файлы для проекта. */
  readonly approved: boolean
}

/**
 * Всё, что подключает файл, — по порядку чтения (в глубину). `external` — внешние файлы, которые
 * встретились: без разрешения они не прочитаны и ждут решения.
 */
export async function expand(root: Source, options: Options): Promise<{ files: Imported[]; external: string[] }> {
  const files: Imported[] = []
  const external: string[] = []
  const seen = new Set([root.real])
  const visit = async (from: Source, hop: number): Promise<void> => {
    if (hop > options.depth) return
    for (const path of references(from.content, from.path, options.home)) {
      if (options.external(path)) {
        if (!external.includes(path)) external.push(path)
        if (!options.approved) continue
      }
      const read = await options.read(path)
      if (!read || seen.has(read.real)) continue
      seen.add(read.real)
      const file = { path, real: read.real, content: read.content, from: from.path }
      files.push(file)
      await visit(file, hop + 1)
    }
  }
  await visit(root, 1)
  return { files, external }
}

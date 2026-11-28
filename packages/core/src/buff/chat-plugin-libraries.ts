export * as BuffChatPluginLibraries from "./chat-plugin-libraries.js"

import path from "node:path"
import { createHash } from "node:crypto"
import { Effect } from "effect"
import { BuffChatPlugin } from "@opencode/schema/buff-chat-plugin"
import type { FSUtil } from "@opencode/util/fs-util"

/**
 * Библиотеки плагинов чатов (#991). Плагин называет, что ему нужно извне (three.js, d3), и
 * ядро скачивает это в `lib/` его папки: страница отрисовщика уходит клиентам уже с ними, и
 * плагин рисует без сети — на телефоне в метро, на странице шаринга. Не скачалось — вид берёт
 * библиотеку по адресу из сети: у рамки она есть.
 */

const DOWNLOAD_MS = 30_000

/** Файл скачанной копии библиотеки в папке плагина; другой адрес — другая копия, старая не в ходу. */
export const fileOf = (library: BuffChatPlugin.Library) =>
  `${BuffChatPlugin.FILES.libraries}/${encodeURIComponent(library.name)}-${createHash("sha256").update(library.url).digest("hex").slice(0, 8)}.js`

/**
 * Скачать библиотеки, которых в папке ещё нет. Отдаёт, что не вышло, словами для модели:
 * такая библиотека остаётся по адресу из сети.
 */
export const download = Effect.fnUntraced(function* (
  fs: FSUtil.Interface,
  directory: string,
  libraries: readonly BuffChatPlugin.Library[],
  files: Readonly<Record<string, string>>,
) {
  const failed: string[] = []
  for (const library of libraries) {
    if (files[fileOf(library)] !== undefined) continue
    const text = yield* Effect.promise(() => fetchText(library.url))
    if (typeof text !== "string") {
      failed.push(`${library.name} (${library.url}): ${text.problem}`)
      continue
    }
    yield* fs.writeWithDirs(path.join(directory, fileOf(library)), text).pipe(
      Effect.catch((cause) => Effect.sync(() => void failed.push(`${library.name}: ${cause.message}`))),
    )
  }
  return failed
})

async function fetchText(url: string): Promise<string | { problem: string }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS), redirect: "follow" }).catch(
    (error: unknown) => ({ problem: error instanceof Error ? error.message : String(error) }),
  )
  if ("problem" in response) return response
  if (!response.ok) return { problem: `HTTP ${response.status}` }
  const body = await response.arrayBuffer().catch(() => undefined)
  if (!body) return { problem: "the download broke off" }
  if (body.byteLength > BuffChatPlugin.LIMITS.libraryBytes)
    return { problem: `larger than ${BuffChatPlugin.LIMITS.libraryBytes / 1024 / 1024} MB` }
  return new TextDecoder().decode(body)
}

/**
 * Страница отрисовщика для клиентов: перед видом — его библиотеки. Модули — import map (копия
 * из папки как data-адрес, иначе адрес в сети), скрипты — вписаны, иначе `<script src>`.
 */
export function page(view: string, libraries: readonly BuffChatPlugin.Library[], files: Readonly<Record<string, string>>) {
  if (!libraries.length) return view
  const copy = (library: BuffChatPlugin.Library) => files[fileOf(library)]
  const modules = libraries.filter((library) => library.kind === "module")
  const imports = Object.fromEntries(
    modules.map((library) => {
      const text = copy(library)
      return [
        library.name,
        text === undefined ? library.url : `data:text/javascript;base64,${Buffer.from(text).toString("base64")}`,
      ]
    }),
  )
  const scripts = libraries
    .filter((library) => library.kind === "script")
    .map((library) => {
      const text = copy(library)
      return text === undefined
        ? `<script src="${library.url.replace(/"/g, "&quot;")}"></script>`
        : `<script>${text.replace(/<\/script/gi, "<\\/script")}</script>`
    })
  return [
    ...(modules.length
      ? [`<script type="importmap">${JSON.stringify({ imports }).replace(/</g, "\\u003c")}</script>`]
      : []),
    ...scripts,
    view,
  ].join("\n")
}

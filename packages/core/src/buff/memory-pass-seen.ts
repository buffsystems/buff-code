export * as BuffMemoryPassSeen from "./memory-pass-seen.js"

import { readdir, readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import path from "node:path"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"

/**
 * Что фоновый проход памяти видит и что после него видно (#1137): отрезок чата, который ему
 * отдают, и снимок каталога памяти для подсчёта сделанного.
 */
export interface Message {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly text: string
  /** Инструменты, которые вызвал ответ. */
  readonly tools: readonly string[]
}

/**
 * Отрезок чата для прохода: последние сообщения всего чата — не больше `messages` штук и, вторым
 * пределом, не больше `chars` знаков. Первые `reviewed` сообщений чата уже просмотрены: попавшие в
 * окно идут отдельной частью — только как контекст (в нём, например, видна просьба не пользоваться
 * памятью); судить проход должен лишь новую часть.
 */
export function excerpt(
  all: readonly Message[],
  reviewed: number,
  window: { readonly messages: number; readonly chars: number },
) {
  const lines: { readonly old: boolean; readonly text: string }[] = []
  let size = 0
  for (const item of all
    .map((message, at) => ({ message, old: at < reviewed }))
    .filter((item) => item.message.text.trim())
    .slice(-window.messages)
    .toReversed()) {
    const line = BuffMemoryPassRoles.said(item.message.role, item.message.text.trim())
    if (lines.length > 0 && size + line.length > window.chars) break
    lines.unshift({
      old: item.old,
      text: lines.length === 0 && line.length > window.chars ? line.slice(0, window.chars) : line,
    })
    size += line.length
  }
  const join = (old: boolean) =>
    lines
      .filter((line) => line.old === old)
      .map((line) => line.text)
      .join("\n\n")
  return [
    ...(join(true) ? [BuffMemoryPassRoles.part("reviewed", join(true))] : []),
    ...(join(false) ? [BuffMemoryPassRoles.part("new", join(false))] : []),
  ].join("\n\n")
}

/** Каталоги памяти как есть: по снимкам до и после меряется, что проход изменил. */
export async function snapshot(dirs: readonly string[]): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const [index, dir] of dirs.entries()) {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith(".md") || name.startsWith(".")) continue
      const text = await readFile(path.join(dir, name), "utf8").catch(() => undefined)
      if (text !== undefined) files[index === 0 ? name : `${index}/${name}`] = text
    }
  }
  return files
}

/** Отпечаток каталога памяти (#1147): меняется с любой записью и оглавлением, служебные файлы не в счёт. */
export async function fingerprint(dir: string): Promise<string> {
  const files = await snapshot([dir])
  const hash = createHash("sha256")
  for (const name of Object.keys(files).toSorted()) hash.update(`${name}\0${files[name]}\0`)
  return hash.digest("hex")
}

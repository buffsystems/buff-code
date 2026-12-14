export * as InstructionTouched from "./touched.js"

import { resolve } from "path"

const READERS = new Set(["cat", "head", "tail", "less", "more"])
const WITH_VALUE = new Set(["-n", "-c"])

/** Buff (#1137): каких файлов коснулся вызов инструмента — по ним подгружаются инструкции и правила. */
/**
 * Файлы, которые читает команда оболочки: `cat`, `head` и подобные на одном файле — это чтение,
 * как инструментом. Всё сложнее (несколько файлов, переменные) не считается.
 */
export function shellReads(command: string): string[] {
  return command.split(/&&|\|\||[;|\n]/).flatMap((segment) => {
    const words = segment.match(/'[^']*'|"[^"]*"|\S+/g) ?? []
    if (!READERS.has(words[0] ?? "")) return []
    const files: string[] = []
    for (let i = 1; i < words.length; i++) {
      const word = words[i]!
      if (WITH_VALUE.has(word)) i++
      else if (!word.startsWith("-")) files.push(word.replace(/^(['"])(.*)\1$/, "$2"))
    }
    return files.length === 1 && !/[$`*?<>]/.test(files[0]!) ? files : []
  })
}

const text = (value: unknown, key: string) => {
  const found = (value as { readonly [key: string]: unknown } | undefined)?.[key]
  return typeof found === "string" && found ? found : undefined
}

/**
 * Файлы, которых коснулся вызов инструмента, — относительно каталога чата: запись и правка — их
 * файл; патч — каждый добавленный и изменённый файл; команда оболочки — файл, который она читает.
 */
export function files(tool: string, input: unknown, directory: string): string[] {
  const at = (path: string, base = directory) => resolve(base, path)
  if (tool === "write" || tool === "edit") return [text(input, "path")].flatMap((path) => (path ? [at(path)] : []))
  if (tool === "patch")
    return [...(text(input, "patchText") ?? "").matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)].map(
      (match) => at(match[1]!.trim()),
    )
  if (tool === "shell") {
    const base = at(text(input, "workdir") ?? ".")
    return shellReads(text(input, "command") ?? "").map((path) => at(path, base))
  }
  return []
}

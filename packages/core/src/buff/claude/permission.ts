// Buff (#1174): запрос разрешения Claude Code — запросом разрешения Buff Code.
//
// Claude Code спрашивает о вызове инструмента; человек отвечает в окне разрешений Buff Code, и
// «разрешать всегда» запоминает Buff Code — теми же правилами, что и для своих инструментов
// (`edit` по пути файла, `shell` по команде), так что режим разрешений чата действует и здесь.
export * as ClaudePermission from "./permission.js"

import path from "node:path"
import type { FileDiff } from "@opencode/schema/file-diff"
import { Effect } from "effect"
import { ShellParse } from "../../shell/parse.js"
import { fileDiff } from "../../tool/plugin/file-diff.js"

const text = (value: unknown) => (typeof value === "string" ? value : "")

export interface Request {
  readonly action: string
  readonly resources: string[]
  /** Что запомнить на «разрешать всегда». */
  readonly save: string[]
  readonly metadata?: Record<string, unknown>
}

/** `name` и `input` — уже в словах инструментов Buff Code. Команду терминала разбирает `shell`. */
export function request(name: string, input: Record<string, unknown>, directory: string): Request {
  switch (name) {
    case "edit":
    case "write":
    case "NotebookEdit":
      return { action: "edit", resources: [relative(text(input.path ?? input.notebook_path), directory)], save: ["*"] }
    case "read":
    case "glob":
    case "grep":
      return { action: name, resources: [relative(text(input.path), directory) || "*"], save: ["*"] }
    case "webfetch":
      return { action: "webfetch", resources: [text(input.url) || "*"], save: ["*"], metadata: input }
    case "websearch":
      return { action: "websearch", resources: [text(input.query) || "*"], save: ["*"], metadata: input }
    default:
      return { action: name, resources: ["*"], save: ["*"], metadata: input }
  }
}

/**
 * Команда терминала — по частям, как у своего инструмента (#1311): правило «всегда» на `cat *` не
 * должно пропускать `cat a && rm b`, поэтому разрешена команда, только когда разрешена каждая часть.
 * Claude Code исполняет `Bash` через bash на любой системе. Не разобранную команду не запоминаем.
 */
export const shell = Effect.fnUntraced(function* (input: Record<string, unknown>, directory: string) {
  const command = text(input.command)
  const parsed = yield* ShellParse.scan(command, "bash", directory).pipe(
    Effect.orElseSucceed((): ShellParse.Result => ({ commands: [], directories: [] })),
  )
  const parts = parsed.commands
  return {
    action: "shell",
    resources: parts.length ? parts.map((part) => part.resource) : [command],
    save: [...new Set(parts.map((part) => part.save))],
    metadata: input,
  } satisfies Request
})

/**
 * Правка, о которой спрашивает Claude Code, — тем же видом «было → стало», что у правок Buff Code:
 * человек видит изменение в окне разрешения и в карточке. `before` — файл сейчас; нет файла — `undefined`.
 */
export function preview(
  name: string,
  input: Record<string, unknown>,
  directory: string,
  before: string | undefined,
): typeof FileDiff.Info.Type | undefined {
  const file = relative(text(input.path), directory)
  if (!file) return
  if (name === "write")
    return fileDiff(file, before ?? "", text(input.content), before === undefined ? "added" : "modified")
  if (name !== "edit" || before === undefined) return
  const from = text(input.oldString)
  const to = text(input.newString)
  if (!from || !before.includes(from)) return
  return fileDiff(
    file,
    before,
    input.replaceAll === true ? before.split(from).join(to) : before.replace(from, () => to),
  )
}

const relative = (file: string, directory: string) => {
  if (!file || !path.isAbsolute(file)) return file
  const inside = path.relative(directory, file)
  return inside.startsWith("..") ? file : inside
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Вопросы `AskUserQuestion` — вопросами инструмента `question` Buff Code. */
export function questions(input: Record<string, unknown>) {
  const list = Array.isArray(input.questions) ? input.questions.filter(record) : []
  return {
    questions: list.map((item) => ({
      question: text(item.question),
      header: text(item.header),
      options: (Array.isArray(item.options) ? item.options.filter(record) : []).map((option) => ({
        label: text(option.label),
        description: text(option.description),
      })),
      multiple: item.multiSelect === true,
    })),
  }
}

/** Ответы человека — как их ждёт `AskUserQuestion`: текст вопроса → выбранное. */
export function answers(input: Record<string, unknown>, given: ReadonlyArray<ReadonlyArray<string>>) {
  const list = Array.isArray(input.questions) ? input.questions.filter(record) : []
  return Object.fromEntries(list.map((item, index) => [text(item.question), (given[index] ?? []).join(", ")]))
}

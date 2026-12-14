// Buff (#1138): инструменты Claude Code и Codex — инструментами Buff Code, где они одно и то же:
// лента рисует свои (`shell`, `read`, `edit`, …) с иконкой, путём и разницей, а чужое имя — общей
// плашкой с именем. Вход переводится в поля инструмента Buff (`file_path` → `path`); исходное имя
// остаётся в метаданных шага. Чего у Buff нет — переносится как есть, под своим именем.
import type { Schema } from "effect"
import { str } from "./model.js"

export interface Mapped {
  name: string
  input: Record<string, unknown>
  metadata?: Record<string, Schema.Json>
}

const pick = (input: Record<string, unknown>, fields: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(fields)
      .filter(([from]) => input[from] !== undefined)
      .map(([from, to]) => [to, input[from]]),
  )

/** Claude Code: имя и вход `tool_use`. */
export function claudeTool(name: string, input: Record<string, unknown>): Mapped {
  switch (name) {
    case "Bash":
      return {
        name: "shell",
        input: pick(input, {
          command: "command",
          description: "description",
          timeout: "timeout",
          run_in_background: "background",
        }),
      }
    case "Read":
      return { name: "read", input: pick(input, { file_path: "path", offset: "offset", limit: "limit" }) }
    case "Write":
      return { name: "write", input: pick(input, { file_path: "path", content: "content" }) }
    case "Edit":
      return {
        name: "edit",
        input: pick(input, {
          file_path: "path",
          old_string: "oldString",
          new_string: "newString",
          replace_all: "replaceAll",
        }),
      }
    case "Glob":
      return { name: "glob", input: pick(input, { pattern: "pattern", path: "path" }) }
    case "Grep":
      return {
        name: "grep",
        input: pick(input, {
          pattern: "pattern",
          path: "path",
          glob: "include",
          type: "type",
          output_mode: "outputMode",
        }),
      }
    case "WebFetch":
      return { name: "webfetch", input: pick(input, { url: "url", prompt: "prompt" }) }
    case "WebSearch":
    case "web_search":
      return { name: "websearch", input: pick(input, { query: "query" }) }
    case "Agent":
    case "Task":
      return {
        name: "subagent",
        input: {
          agent: str(input.subagent_type) || "general",
          ...pick(input, { description: "description", prompt: "prompt" }),
        },
      }
    case "TodoWrite":
      return { name: "todowrite", input }
    case "Skill":
      return {
        name: "skill",
        input: { name: str(input.skill) || str(input.command), ...pick(input, { args: "args" }) },
      }
    default:
      return { name, input }
  }
}

/** Codex: имя и вход вызова (`function_call` — JSON-аргументы, `custom_tool_call` — текст). */
export function codexTool(name: string, input: Record<string, unknown> | string): Mapped {
  if (typeof input === "string") {
    if (name === "apply_patch") return patchTool(input)
    if (name === "exec") return execTool(input)
    return { name, input: { input } }
  }
  switch (name) {
    case "shell":
    case "container.exec":
    case "local_shell":
      return {
        name: "shell",
        input: { command: commandLine(input.command), ...pick(input, { workdir: "workdir", timeout_ms: "timeout" }) },
      }
    case "exec_command":
      return {
        name: "shell",
        input: { command: commandLine(input.cmd ?? input.command), ...pick(input, { workdir: "workdir" }) },
      }
    case "apply_patch":
      return patchTool(str(input.input) || str(input.patch))
    case "view_image":
      return { name: "read", input: pick(input, { path: "path" }) }
    case "web_search":
      return { name: "websearch", input: pick(input, { query: "query" }) }
    case "update_plan":
      return { name: "todowrite", input }
    default:
      return { name, input }
  }
}

/** Команда Codex — массив argv (`["bash","-lc","…"]`) или строка — одной строкой оболочки. */
export function commandLine(command: unknown): string {
  if (typeof command === "string") return command
  if (!Array.isArray(command)) return ""
  const argv = command.map(String)
  if (argv.length === 3 && /(^|\/)(ba|z|da)?sh$/.test(argv[0]!) && /^-l?c$/.test(argv[1]!)) return argv[2]!
  return argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`)).join(" ")
}

// Новый Codex зовёт команды скриптом: `const r = await tools.exec_command({cmd:"…"}); text(r.output)`.
// Один такой вызов — та же команда оболочки; остальное — скрипт как есть.
const EXEC = /^\s*const \w+ = await tools\.exec_command\(\{\s*cmd:\s*("(?:[^"\\]|\\.)*")/

function execTool(code: string): Mapped {
  const match = EXEC.exec(code)
  if (match && code.split("tools.").length === 2) {
    try {
      const command: unknown = JSON.parse(match[1]!)
      if (typeof command === "string") return { name: "shell", input: { command } }
    } catch {
      // Строка JS, которую JSON не берёт, — остаётся скриптом.
    }
  }
  return { name: "execute", input: { code } }
}

/**
 * `apply_patch` Codex (`*** Begin Patch` … `*** Update File: путь` … `@@` … `-`/`+`/` `) — шагом
 * `patch` с разницей по файлам, как её показывает лента. Номеров строк в патче Codex нет: ханки
 * нумеруются подряд, чтобы разница читалась.
 */
export function patchTool(patchText: string): Mapped {
  const files = patchFiles(patchText)
  return { name: "patch", input: { patchText }, ...(files.length ? { metadata: { files } } : {}) }
}

type FileDiff = {
  file: string
  patch: string
  additions: number
  deletions: number
  status: "added" | "deleted" | "modified"
}

function patchFiles(text: string): FileDiff[] {
  const out: FileDiff[] = []
  let current: { file: string; status: FileDiff["status"]; hunks: string[][] } | undefined
  const flush = () => {
    if (current) out.push(unified(current.file, current.status, current.hunks))
    current = undefined
  }
  for (const line of text.split("\n")) {
    if (line.startsWith("*** End Patch")) break
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
    if (header) {
      flush()
      const status = header[1] === "Add" ? "added" : header[1] === "Delete" ? "deleted" : "modified"
      current = { file: header[2]!.trim(), status, hunks: [[]] }
      continue
    }
    if (!current) continue
    const moved = /^\*\*\* Move to: (.+)$/.exec(line)
    if (moved) current.file = moved[1]!.trim()
    else if (line.startsWith("@@")) current.hunks.push([])
    else if (/^[ +-]/.test(line)) current.hunks.at(-1)!.push(line)
    else if (line === "") current.hunks.at(-1)!.push(" ")
  }
  flush()
  return out
}

function unified(file: string, status: FileDiff["status"], hunks: string[][]): FileDiff {
  const body: string[] = []
  let additions = 0
  let deletions = 0
  let oldLine = 1
  let newLine = 1
  for (const hunk of hunks.filter((h) => h.some((l) => l !== " "))) {
    const oldCount = hunk.filter((l) => !l.startsWith("+")).length
    const newCount = hunk.filter((l) => !l.startsWith("-")).length
    additions += hunk.filter((l) => l.startsWith("+")).length
    deletions += hunk.filter((l) => l.startsWith("-")).length
    body.push(`@@ -${oldCount ? oldLine : 0},${oldCount} +${newCount ? newLine : 0},${newCount} @@`, ...hunk)
    oldLine += oldCount + 1
    newLine += newCount + 1
  }
  const from = status === "added" ? "/dev/null" : `a/${file}`
  const to = status === "deleted" ? "/dev/null" : `b/${file}`
  return { file, patch: [`--- ${from}`, `+++ ${to}`, ...body].join("\n") + "\n", additions, deletions, status }
}

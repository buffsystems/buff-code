export * as WindowsToolsPrompt from "./prompt.js"

import bashTemplate from "../prompts/windows-shell-bash.md" with { type: "text" }
import pythonTemplate from "../prompts/windows-shell-python.md" with { type: "text" }
import toolsTemplate from "../prompts/windows-shell-tools.md" with { type: "text" }
import { WindowsToolsCurrent } from "./current.js"
import { WindowsToolsPlan } from "./plan.js"

/**
 * Что сказать модели в описании инструмента команд на Windows (#1135): какая оболочка и какие
 * программы есть на самом деле. Текст — в шаблонах `prompts/windows-shell-*.md`; здесь только
 * выбор шаблона и список программ. Без состояния набора (не Windows) — ничего.
 */
export function note(shell: string, current = WindowsToolsCurrent.get()) {
  if (!current) return ""
  const has = WindowsToolsPlan.available(current.found, current.installed)
  const bash = shell === "bash"
  const tools = [
    has.git && "git",
    has.python && "python",
    has.python && "python3",
    has.jq && "jq",
    has.zip && "zip",
    bash && has.unzip && "unzip",
  ].filter((name): name is string => typeof name === "string")
  const lines = [bash ? bashTemplate : tools.length > 0 ? toolsTemplate : "", has.python ? pythonTemplate : ""]
  return lines
    .map((line) => line.trim().replace("{tools}", tools.join(", ")))
    .filter(Boolean)
    .join(" ")
}

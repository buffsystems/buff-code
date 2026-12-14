export * as SessionSystemPrompt from "./system-prompt.js"

import PROMPT from "./runner/prompt/system.txt"

// Buff (#1142): results of calls made inside `execute` stay out of the conversation.
export const CODE_MODE_DEFAULT =
  "- Read files, search and run commands from inside `execute` by default: the program calls `tools.read`, `tools.grep`, `tools.glob` and `tools.shell`, keeps their results to itself and returns only what you need, so long output never fills the conversation. Call those tools directly only when you need the whole result in front of you, such as a file you are about to edit."
// The same line when the experimental switch leaves those tools inside `execute` only.
export const CODE_MODE_ONLY =
  "- Files, search, shell commands and edits are available only inside `execute`: the program calls `tools.read`, `tools.grep`, `tools.glob`, `tools.shell`, `tools.edit`, `tools.write` and `tools.patch`, keeps their results to itself and returns only what you need, so long output never fills the conversation."

export function make(tools: string[]) {
  return render(PROMPT, tools)
}

export function render(prompt: string, tools: string[]) {
  const instructions: string[] = []
  // Buff (#1142): results of calls made inside `execute` stay out of the conversation.
  if (tools.includes("execute") && (tools.includes("shell") || tools.includes("read"))) {
    instructions.push(CODE_MODE_DEFAULT)
  }
  if (tools.includes("shell")) {
    instructions.push(
      "- Prefer dedicated tools over shell commands; fall back to the shell when a tool cannot do what you need.",
      "- Do not chain shell commands with separators like `echo \"====\";` or `printf '---'`; the output becomes noisy in a way that makes the user's side of the conversation worse.",
    )
  }
  if (tools.includes("write")) {
    instructions.push(
      "- Use the write tool to create files or completely replace their content. Prefer using the edit tool for targeted changes.",
    )
  }
  if (tools.includes("edit")) {
    instructions.push(
      "- Use the edit tool for targeted changes to existing text files. It replaces the exact text in `oldString` with `newString`, and the values must differ. By default, `oldString` must occur exactly once. If it occurs multiple times, include more surrounding context to make it unique or set `replaceAll` to true to replace every occurrence.",
    )
  }
  return prompt.replace("${OPENCODE_TOOL_GUIDANCE}", instructions.join("\n"))
}
